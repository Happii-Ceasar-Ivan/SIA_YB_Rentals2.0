import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LitNumeral } from "./LitNumeral";

describe("LitNumeral", () => {
  it("exposes the whole text as its accessible name", () => {
    render(<LitNumeral text="1,500" lit={false} />);
    expect(screen.getByRole("img", { name: "1,500" })).toBeInTheDocument();
  });

  it("renders one hidden span per glyph and a lit class when lit", () => {
    const { container } = render(<LitNumeral text="2,500" lit />);
    const glyphs = container.querySelectorAll(".lit-glyph");
    expect(glyphs).toHaveLength(5);
    glyphs.forEach((g) => expect(g).toHaveAttribute("aria-hidden", "true"));
    expect(container.firstElementChild).toHaveClass("is-lit");
  });
});
