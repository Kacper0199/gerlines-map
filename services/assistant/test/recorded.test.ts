import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Capabilities, MessageMetadata, visibleText } from "@gerlines/assistant-contract";
import { EXAMPLES } from "@gerlines/assistant-contract/examples";
import { describe, expect, it } from "vitest";
import { AnswerStream, followupsOf } from "../src/answer.ts";
import { ask, chatRequest, harness, partsOf, testConfig } from "./helpers.ts";

function recordedDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "assistant-recorded-"));
  writeFileSync(
    join(dir, "index.json"),
    JSON.stringify({
      questions: [
        {
          id: "station-today",
          needs: null,
          texts: {
            en: "How punctual are trains at Köln Hbf today?",
            de: "Wie pünktlich sind die Züge heute in Köln Hbf?",
            pl: "Jak punktualne są dziś pociągi na Köln Hbf?",
          },
        },
        {
          id: "this-train",
          needs: "train",
          liveOnly: true,
          texts: {
            en: "How late is this train?",
            de: "Wie spät ist dieser Zug?",
            pl: "Ile spóźnienia ma ten pociąg?",
          },
        },
      ],
    }),
  );
  const example = EXAMPLES["station-today.en"];
  writeFileSync(
    join(dir, "station-today.en.json"),
    JSON.stringify({ ...example, origin: "recorded", questionId: "station-today" }),
  );
  return dir;
}

describe("recorded mode", () => {
  const config = testConfig({ ASSISTANT_MODE: "recorded", ASSISTANT_RECORDED_DIR: recordedDir() });
  const fast = { ...config, replayDelayMs: 0 };

  it("says so in its capabilities and lists only the questions it has an answer for", async () => {
    const { app } = harness({ config: fast });
    const english = Capabilities.parse(
      await (await app.request("/assistant/v1/capabilities?locale=en")).json(),
    );
    expect(english.mode).toBe("recorded");
    expect(english.freeText).toBe(false);
    expect(english.note).toMatch(/^Demo without a language model/);
    expect(english.suggestions).toEqual([
      {
        id: "station-today",
        text: "How punctual are trains at Köln Hbf today?",
        needs: null,
        recorded: true,
      },
    ]);
    const polish = Capabilities.parse(
      await (await app.request("/assistant/v1/capabilities?locale=pl")).json(),
    );
    expect(polish.suggestions).toEqual([]);
  });

  it("plays the recorded answer of a question id as a new message", async () => {
    const { app, logs } = harness({ config: fast });
    const first = await ask(app, chatRequest("anything", { questionId: "station-today" }));
    const second = await ask(app, chatRequest("anything", { questionId: "station-today" }));
    expect(visibleText(first.message?.parts ?? [])).toBe(
      "At Köln Hbf, 76.2% of observed arrivals today were punctual, and 3.2% of stops were cancelled (24 of 747).",
    );
    const deltas = partsOf(first, "text-delta").map((chunk) => chunk.delta);
    expect(deltas.length).toBeGreaterThan(5);
    expect(deltas.every((delta) => delta.trim().split(/\s+/).length <= 3)).toBe(true);
    expect(partsOf(first, "data-table")).toHaveLength(1);
    expect(first.message?.id).not.toBe(second.message?.id);
    expect(MessageMetadata.parse(first.message?.metadata).mode).toBe("recorded");
    expect(logs.map((event) => event.outcome)).toEqual(["recorded", "recorded"]);
  });

  it("finds a listed question by its exact text in any language", async () => {
    const { app } = harness({ config: fast });
    const answer = await ask(
      app,
      chatRequest("wie pünktlich sind die Züge heute in Köln Hbf", { locale: "de" }),
    );
    expect(visibleText(answer.message?.parts ?? [])).toMatch(/^At Köln Hbf/);
  });

  it("answers free text with the fixed sentence in the page's language and calls nothing", async () => {
    const { app, rows } = harness({ config: fast });
    const answer = await ask(
      app,
      chatRequest("Welche Züge fahren nach Leipzig?", { locale: "de" }),
    );
    expect(answer.status).toBe(200);
    const notice = partsOf(answer, "data-notice")[0]?.data;
    expect(notice?.kind).toBe("recorded_only");
    expect(notice?.text).toMatch(/^Diese Demo läuft ohne Sprachmodell/);
    expect(rows).toEqual([]);
  });

  it("lists every question in live mode and marks the recorded ones", async () => {
    const live = testConfig({ ASSISTANT_RECORDED_DIR: config.recordedDir });
    const { app } = harness({ config: live });
    const capabilities = Capabilities.parse(
      await (await app.request("/assistant/v1/capabilities?locale=en")).json(),
    );
    expect(capabilities.mode).toBe("live");
    expect(capabilities.freeText).toBe(true);
    expect(capabilities.suggestions.map((item) => [item.id, item.needs, item.recorded])).toEqual([
      ["station-today", null, true],
      ["this-train", "train", false],
    ]);
  });
});

describe("the answer stream", () => {
  const context = { language: "en" as const, calls: [], question: "Where is RE7 17420?" };

  function run(pieces: string[], held = false) {
    const stream = new AnswerStream(context, held);
    const shown = pieces.map((piece) => stream.push(piece));
    const end = stream.end();
    return { shown, end, stream };
  }

  it("cuts the follow-up lines out of the answer however the text is split", () => {
    const whole =
      "The data has no train of that number today.\n\n###\nWhich trains run on this line?\nHow punctual is the line?";
    for (const size of [1, 3, 7, 200]) {
      const pieces = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];
      const { shown, end } = run(pieces);
      expect(shown.join("") + end.text).toBe("The data has no train of that number today.");
      expect(end.followups).toEqual([
        "Which trains run on this line?",
        "How punctual is the line?",
      ]);
    }
  });

  it("keeps a line that only starts like the marker", () => {
    const { shown, end } = run(["First line.\n", "#", " not a marker"]);
    expect(shown.join("") + end.text).toBe("First line.\n# not a marker");
  });

  it("gives nothing out once a number of the model's own appears", () => {
    const { shown, end, stream } = run([
      "The train is running. ",
      "It is about 12 minutes late, ",
      "which is a lot.",
    ]);
    expect(shown.join("") + end.text).not.toMatch(/12/);
    expect(stream.refused).toBe(true);
    expect(stream.refusals[0]?.kind).toBe("bare_number");
  });

  it("holds everything until the end when asked to", () => {
    const { shown, end } = run(["The data has no train ", "of that number today."], true);
    expect(shown).toEqual(["", ""]);
    expect(end.text).toBe("The data has no train of that number today.");
  });

  it("drops follow-ups with a number, a link or a reference", () => {
    expect(
      followupsOf(
        "- Which trains leave after 18:00?\n- See https://example.org for more\n- How late is {{0:delayMinutes}}?\n- Is the next train on time?",
        context,
      ),
    ).toEqual(["Is the next train on time?"]);
  });
});
