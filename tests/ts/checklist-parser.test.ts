import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseChecklistInput } from "../../src/household/static/ui/ts/checklist-parser.ts";

describe("parseChecklistInput", () => {
  it("parses markdown checkbox lists and preserves commas inside amounts", () => {
    const raw = `

- [ ] Sell $15,167.00 from Savings (SNSXX) to Schwab Main
- [ ] Transfer $1,293.00 from Joint Checking to Judith (Fremont Bank) (reimbursement)
- [ ] Transfer $19,384.50 from Schwab Main to Schwab (Judith) (invest residual)
- [ ] Transfer $15,226.00 from Joint Checking to Schwab (Steven) (invest residual)
- [ ] Transfer $4,158.50 from Schwab Main to Schwab (Steven) (invest residual)
- [ ] Transfer $3,704.00 from Schwab Main to Wells Fargo (Steven) (reimbursement)
`;
    const parsed = parseChecklistInput(raw);
    assert.equal(parsed.looksNumbered, false);
    assert.deepEqual(parsed.items, [
      "Sell $15,167.00 from Savings (SNSXX) to Schwab Main",
      "Transfer $1,293.00 from Joint Checking to Judith (Fremont Bank) (reimbursement)",
      "Transfer $19,384.50 from Schwab Main to Schwab (Judith) (invest residual)",
      "Transfer $15,226.00 from Joint Checking to Schwab (Steven) (invest residual)",
      "Transfer $4,158.50 from Schwab Main to Schwab (Steven) (invest residual)",
      "Transfer $3,704.00 from Schwab Main to Wells Fargo (Steven) (reimbursement)",
    ]);
  });

  it("detects numbered lists and strips numeric prefixes", () => {
    const raw = "1. First step\n2. Second step\n3) Third step";
    const parsed = parseChecklistInput(raw);
    assert.equal(parsed.looksNumbered, true);
    assert.deepEqual(parsed.items, ["First step", "Second step", "Third step"]);
  });

  it("strips bullet and checkbox markers from mixed multi-line lists without setting looksNumbered", () => {
    const raw = "* [x] Alpha\n• Beta\n- Gamma\n  [ ] Delta\n  > Epsilon\n";
    const parsed = parseChecklistInput(raw);
    assert.equal(parsed.looksNumbered, false);
    assert.deepEqual(parsed.items, ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]);
  });

  it("preserves leading parentheses, currency symbols, and decimals", () => {
    const raw = "(Optional) Call bank\n$500 transfer\n3.5% APR check\n2026 taxes";
    const parsed = parseChecklistInput(raw);
    assert.equal(parsed.looksNumbered, false);
    assert.deepEqual(parsed.items, [
      "(Optional) Call bank",
      "$500 transfer",
      "3.5% APR check",
      "2026 taxes",
    ]);
  });

  it("skips blank lines and marker-only lines", () => {
    const raw = "\n- [ ]\n---\n• Real item\n   \n";
    const parsed = parseChecklistInput(raw);
    assert.deepEqual(parsed.items, ["Real item"]);
  });

  it("keeps comma-separated single-line behavior while preserving digit commas", () => {
    assert.deepEqual(parseChecklistInput("milk, eggs, bread"), {
      items: ["milk", "eggs", "bread"],
      looksNumbered: false,
    });
    assert.deepEqual(parseChecklistInput("Pay $1,200.00 rent, buy groceries"), {
      items: ["Pay $1,200.00 rent", "buy groceries"],
      looksNumbered: false,
    });
  });

  it("keeps single-line checkbox or numbered items intact", () => {
    assert.deepEqual(parseChecklistInput("- [ ] Sell $15,167.00, then confirm"), {
      items: ["Sell $15,167.00, then confirm"],
      looksNumbered: false,
    });
    assert.deepEqual(parseChecklistInput("1. Call Bob, ask about quote"), {
      items: ["Call Bob, ask about quote"],
      looksNumbered: false,
    });
  });

  it("returns empty for blank or punctuation-only input", () => {
    assert.deepEqual(parseChecklistInput("   \n\t  "), { items: [], looksNumbered: false });
    assert.deepEqual(parseChecklistInput("- [ ] "), { items: [], looksNumbered: false });
  });
});
