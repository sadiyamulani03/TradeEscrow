import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Stamp } from "../src/components/Stamp";
import type { StatusName } from "../src/lib/deal";

const statuses: Array<[StatusName, string, string]> = [
  ["Unfunded", "Awaiting payment", "stamp-unfunded"],
  ["Funded", "Funded", "stamp-funded"],
  ["Shipped", "Shipped", "stamp-shipped"],
  ["Released", "Paid", "stamp-paid"],
  ["Reclaimed", "Refunded", "stamp-refunded"],
  ["Disputed", "Disputed", "stamp-disputed"],
  ["Resolved", "Settled", "stamp-resolved"],
  ["Cancelled", "Cancelled", "stamp-cancelled"],
];

describe("deal status badges", () => {
  it.each(statuses)("renders %s with its semantic label and colour class", (status, label, colourClass) => {
    render(<Stamp status={status} />);
    const badge = screen.getByRole("status", { name: `Status: ${label}` });
    expect(badge).toHaveTextContent(label);
    expect(badge).toHaveClass(colourClass);
    expect(badge).toHaveClass("stamp-lg");
  });

  it("uses the same fixed-size badge class for compact and prominent contexts", () => {
    const { rerender } = render(<Stamp status="Funded" size="sm" />);
    expect(screen.getByRole("status")).toHaveClass("stamp-sm");
    rerender(<Stamp status="Funded" size="lg" />);
    expect(screen.getByRole("status")).toHaveClass("stamp-lg");
  });
});
