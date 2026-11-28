import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CommentCard, initial, when } from "./CommentCard";

describe("CommentCard", () => {
  it("initial() takes the first letter or digit", () => {
    expect(initial("octocat")).toBe("O");
    expect(initial("  _åsa")).toBe("Å");
    expect(initial("42bot")).toBe("4");
    expect(initial("--")).toBe("?");
  });

  it("when() keeps text that is not a date", () => {
    expect(when("soon")).toBe("soon");
  });

  it("shows the author as text, the badge and the time", () => {
    render(
      <CommentCard author="<b>x</b>" time="2026-11-27T10:00:00Z" badge={<span>approved</span>}>
        body
      </CommentCard>,
    );
    const card = screen.getByRole("article");
    expect(card).toHaveTextContent("<b>x</b>");
    expect(card.querySelector(".comment__author b")).toBeNull();
    expect(card).toHaveTextContent("approved");
    expect(card.querySelector("time")).toHaveAttribute("dateTime", "2026-11-27T10:00:00Z");
    expect(card).toHaveTextContent("body");
  });
});
