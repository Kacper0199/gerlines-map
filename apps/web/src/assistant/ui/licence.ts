const PREFIX = "^(?:LicenseRef-)?(?:dcat-ap-de-)?";
const VERSION = "(?:[-_ ]?(\\d\\.\\d))?$";

const withVersion = (name: string, version: string | undefined) =>
  version ? `${name} ${version}` : name;

/** The licence families a source names, each read into the form a person knows. */
const FAMILIES: readonly { readonly pattern: RegExp; readonly name: (terms: string) => string }[] =
  [
    {
      pattern: new RegExp(`${PREFIX}cc[-_ ]?(by(?:[-_ ](?:sa|nd|nc))*|zero|0)${VERSION}`, "i"),
      name: (terms) => (terms === "zero" || terms === "0" ? "CC0" : `CC ${terms.toUpperCase()}`),
    },
    {
      pattern: new RegExp(`${PREFIX}dl[-_ ]de[-_ ](by|zero)${VERSION}`, "i"),
      name: (terms) => `DL-DE ${terms.toUpperCase()}`,
    },
    { pattern: new RegExp(`${PREFIX}(odbl)${VERSION}`, "i"), name: () => "ODbL" },
  ];

/**
 * A licence as a person reads it: CC BY-SA, CC BY 4.0, DL-DE BY 2.0, ODbL 1.0. A code that is none of these is shown as
 * it stands unless it is a private reference (`LicenseRef-…`), which says nothing to a reader: then null.
 */
export function readableLicence(licence: string | null): string | null {
  const code = licence?.trim() ?? "";
  if (code === "") return null;
  for (const family of FAMILIES) {
    const found = family.pattern.exec(code);
    if (found) {
      const terms = (found[1] ?? "").toLowerCase().replace(/[_ ]/g, "-");
      return withVersion(family.name(terms), found[2]);
    }
  }
  return code.startsWith("LicenseRef-") ? null : code;
}
