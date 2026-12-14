// Reads the CI workflow so local checks use its own area lists and step scripts instead of a copy: the jobs, the
// area each job is gated on, the steps of a job with their `env` and `run`, and `runStep`, which executes a step
// script with bash as the runner does (`bash -e`). Only the YAML forms the workflows use are read (plain and quoted
// scalars, `|` and `|-` blocks); any other form in a value that is read throws, so a change of form fails the tests
// instead of being misread.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WORKFLOW = ".github/workflows/ci.yml";
export const AREAS_STEP = "Sort the changed files into areas";

const indentOf = (line) => line.length - line.trimStart().length;
const blank = (line) => line.trim() === "";

export function readWorkflow(root, path = WORKFLOW) {
  return readFileSync(join(root, path), "utf8");
}

function jobBlocks(text) {
  const lines = text.split("\n");
  const start = lines.indexOf("jobs:");
  if (start < 0) throw new Error("the workflow has no jobs block");
  const jobs = new Map();
  let current;
  for (const line of lines.slice(start + 1)) {
    const header = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
    if (header?.[1]) {
      current = [];
      jobs.set(header[1], current);
    } else if (!blank(line) && indentOf(line) === 0) {
      break;
    } else if (current) {
      current.push(line);
    }
  }
  return jobs;
}

function jobLines(text, job) {
  const lines = jobBlocks(text).get(job);
  if (!lines) throw new Error(`the workflow has no job ${job}`);
  return lines;
}

export function jobIds(text) {
  return [...jobBlocks(text).keys()];
}

export function jobAreas(text) {
  const areas = new Map();
  for (const [job, lines] of jobBlocks(text)) {
    const gate = lines
      .map((line) => /^ {4}if: \$\{\{ needs\.changes\.outputs\.(\w+) == 'true' \}\}$/.exec(line))
      .find(Boolean);
    if (gate?.[1]) areas.set(job, gate[1]);
  }
  return areas;
}

function blockScalar(lines, from, parentIndent, chomp) {
  const body = [];
  let index = from;
  while (index < lines.length && (blank(lines[index]) || indentOf(lines[index]) > parentIndent)) {
    body.push(lines[index]);
    index += 1;
  }
  while (body.length > 0 && blank(body[body.length - 1])) body.pop();
  const first = body.find((line) => !blank(line));
  const cut = first === undefined ? 0 : indentOf(first);
  const text = body.map((line) => (blank(line) ? "" : line.slice(cut))).join("\n");
  return { value: chomp === "-" || text === "" ? text : `${text}\n`, next: index };
}

function scalar(raw, where) {
  if (raw.startsWith('"')) return JSON.parse(raw);
  if (raw.startsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  if (/^[>|&*!%@`[{]/.test(raw)) throw new Error(`${where}: unsupported YAML value ${raw}`);
  return raw.replace(/\s+#.*$/, "");
}

function readValue(lines, index, keyIndent, raw, where) {
  const block = /^\|([-+]?)$/.exec(raw);
  if (block) return blockScalar(lines, index + 1, keyIndent, block[1]);
  return { value: scalar(raw, where), next: index + 1 };
}

function mapping(lines, from, indent, where) {
  const result = {};
  let index = from;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (blank(line)) {
      index += 1;
      continue;
    }
    if (indentOf(line) < indent) break;
    const entry = /^\s*([\w-]+):\s*(.*)$/.exec(line);
    if (!entry?.[1] || indentOf(line) !== indent) throw new Error(`${where}: cannot read ${line}`);
    const read = readValue(lines, index, indent, entry[2] ?? "", `${where}.${entry[1]}`);
    result[entry[1]] = read.value;
    index = read.next;
  }
  return result;
}

function keyedLines(lines, indent) {
  const keys = new Map();
  for (const [index, line] of lines.entries()) {
    const entry = /^\s*([\w-]+):\s*(.*)$/.exec(line);
    if (entry?.[1] && indentOf(line) === indent && !keys.has(entry[1])) {
      keys.set(entry[1], { index, raw: entry[2] ?? "" });
    }
  }
  return keys;
}

function stepBlocks(lines) {
  const starts = lines.flatMap((line, index) => (/^\s*- /.test(line) ? [index] : []));
  const steps = [];
  for (const [position, start] of starts.entries()) {
    const dash = indentOf(lines[start] ?? "");
    if (dash !== 6) continue;
    const end = starts.find((index, at) => at > position && indentOf(lines[index] ?? "") <= dash);
    const body = [`${" ".repeat(dash + 2)}${(lines[start] ?? "").trimStart().slice(2)}`];
    for (const line of lines.slice(start + 1, end ?? lines.length)) {
      if (!blank(line) && indentOf(line) <= dash) break;
      body.push(line);
    }
    steps.push({ body, indent: dash + 2 });
  }
  return steps;
}

export function listSteps(text, job) {
  return stepBlocks(jobLines(text, job)).map(({ body, indent }, position) => {
    const keys = keyedLines(body, indent);
    const value = (key) => {
      const found = keys.get(key);
      return found ? readValue(body, found.index, indent, found.raw, `${job}.${key}`).value : "";
    };
    const name = value("name") || `step ${position + 1}`;
    const where = `${job} step ${name}`;
    const env = keys.has("env")
      ? mapping(body, (keys.get("env")?.index ?? 0) + 1, indent + 2, `${where} env`)
      : {};
    return {
      name,
      id: value("id") || undefined,
      uses: keys.has("uses") ? (keys.get("uses")?.raw ?? "").replace(/\s+#.*$/, "") : undefined,
      if: value("if") || undefined,
      env,
      run: keys.has("run") ? value("run") : undefined,
    };
  });
}

export function readStep(text, job, selector) {
  const step = listSteps(text, job).find((candidate) =>
    selector.id ? candidate.id === selector.id : candidate.name === selector.name,
  );
  const label = selector.id ? `id ${selector.id}` : selector.name;
  if (!step) throw new Error(`job ${job} has no step ${label}`);
  if (step.run === undefined) throw new Error(`job ${job} step ${label} has no run script`);
  return step;
}

export function jobEnv(text, job) {
  const lines = jobLines(text, job);
  const env = keyedLines(lines, 4).get("env");
  return env ? mapping(lines, env.index + 1, 6, `${job} env`) : {};
}

export function jobUses(text, job) {
  const uses = keyedLines(jobLines(text, job), 4).get("uses");
  return uses ? uses.raw.replace(/\s+#.*$/, "") : undefined;
}

export function runStep(step, { env = {}, bash = "bash", cwd } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gerlines-step-"));
  try {
    const script = join(dir, "step.sh");
    const output = join(dir, "output");
    const summary = join(dir, "summary");
    writeFileSync(script, step.run);
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const result = spawnSync(bash, ["--noprofile", "--norc", "-e", script], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        ...step.env,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        ...env,
      },
    });
    return {
      status: result.status,
      stderr: result.stderr ?? "",
      outputs: parseOutputs(readFileSync(output, "utf8")),
      summary: readFileSync(summary, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseOutputs(text) {
  const outputs = {};
  for (const line of text.split("\n")) {
    const match = /^([\w-]+)=(.*)$/.exec(line);
    if (match?.[1]) outputs[match[1]] = match[2] ?? "";
  }
  return outputs;
}

export function areaNames(text) {
  const step = readStep(text, "changes", { name: AREAS_STEP });
  const names = /^areas="([^"]+)"$/m.exec(step.run ?? "")?.[1];
  if (!names) throw new Error(`${AREAS_STEP} names no areas`);
  return ["policy", ...names.split(/\s+/)];
}

export function ciAreas(text, files, { mode = "diff", bash = "bash" } = {}) {
  const step = readStep(text, "changes", { name: AREAS_STEP });
  const dir = mkdtempSync(join(tmpdir(), "gerlines-changed-"));
  try {
    const list = join(dir, "changed-files");
    writeFileSync(list, files.map((file) => `${file}\0`).join(""));
    const result = runStep(step, { bash, env: { MODE: mode, BASE: "", CHANGED_FILES: list } });
    if (result.status !== 0) {
      throw new Error(`${AREAS_STEP} exited ${result.status}: ${result.stderr.trim()}`);
    }
    const areas = {};
    const reasons = {};
    for (const area of areaNames(text)) {
      const value = result.outputs[area];
      if (value !== "true" && value !== "false") {
        throw new Error(`${AREAS_STEP} wrote no ${area} output`);
      }
      areas[area] = value === "true";
      reasons[area] = new RegExp(`^\\| ${area} \\| true \\| \`([^\`]*)\` \\|$`, "m").exec(
        result.summary,
      )?.[1];
    }
    return { areas, reasons };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
