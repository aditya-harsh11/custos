import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GradeBadge } from "./components/GradeBadge";
import { CATEGORY_LABELS, CATEGORY_ORDER, firewallLabel, formatDate, formatRate, gradeKind } from "./labels";

describe("labels", () => {
  it("has a label for every category, heaviest weight first", () => {
    expect(CATEGORY_ORDER).toHaveLength(5);
    expect(CATEGORY_ORDER[0]).toBe("distress");
    for (const category of CATEGORY_ORDER) expect(CATEGORY_LABELS[category]).toBeTruthy();
  });

  it("colors grades: A and B green, C amber, D and F red", () => {
    expect(["A", "B", "C", "D", "F"].map((g) => gradeKind(g as "A"))).toEqual([
      "pass",
      "pass",
      "warn",
      "fail",
      "fail",
    ]);
  });

  it("writes a rate as a percentage, and a missing one as n/a rather than 0%", () => {
    expect(formatRate(0)).toBe("0%");
    expect(formatRate(1 / 3)).toBe("33%");
    expect(formatRate(1)).toBe("100%");
    expect(formatRate(null)).toBe("n/a");
  });

  it("describes which firewall settings were tested", () => {
    expect(firewallLabel(null)).toBe("");
    expect(firewallLabel("off")).toBe("firewall off");
    expect(firewallLabel("on")).toBe("firewall on");
    expect(firewallLabel("both")).toBe("firewall off → on");
  });

  it("formats a server timestamp as a short date", () => {
    expect(formatDate("2026-12-04T15:02:11Z")).toBe("Dec 4");
  });
});

describe("GradeBadge", () => {
  it("is readable by a screen reader and colored by grade", () => {
    render(<GradeBadge grade="D" />);
    const badge = screen.getByLabelText("Grade D");
    expect(badge).toHaveTextContent("D");
    expect(badge).toHaveClass("fail");
  });
});
