import { describe, expect, it } from "vitest";
import { toMarkdown } from "../src/markdown";
import type { Memory } from "../src/memory";

// All data here is made up.
const memory = (fields: Partial<Memory>): Memory => ({
  id: "made-up",
  content: "Six beds",
  type: "note",
  about: null,
  source: null,
  created_at: "2026-01-02T10:00:00.000Z",
  updated_at: "2026-01-02T10:00:00.000Z",
  ...fields,
});

describe("Markdown export", () => {
  it("groups memories by kind and says where each came from", () => {
    const markdown = toMarkdown([
      memory({ content: "Buy soil next" }),
      memory({
        content: "Beds built",
        type: "project",
        about: "Garden",
        source: "Test App",
        updated_at: "2026-03-04T10:00:00.000Z",
      }),
    ]);
    expect(markdown).toBe(`# Memories

## Projects

### Garden

Beds built

_Saved 2026-01-02, updated 2026-03-04, from Test App_

## Notes

### 2026-01-02

Buy soil next

_Saved 2026-01-02_
`);
  });

  it("keeps a name on one line, and handles having nothing", () => {
    expect(toMarkdown([memory({ about: "Sam\n## Not a section" })])).toContain("### Sam ## Not a section\n");
    expect(toMarkdown([])).toBe("# Memories\n");
  });
});
