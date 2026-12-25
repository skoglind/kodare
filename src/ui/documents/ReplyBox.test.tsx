import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReplyBox, type PublishOutcome } from "./CommentCard";
import { remoteView, type RemoteView } from "../../state/viewState";

function Box({
  kept,
  onPublish,
}: {
  kept: RemoteView;
  onPublish(t: string): Promise<PublishOutcome>;
}) {
  return (
    <ReplyBox
      label="Comment"
      placeholder="Write"
      host="github.com"
      preview={(t) => <p>{t}</p>}
      onPublish={onPublish}
      kept={kept}
      box="comment"
    />
  );
}

describe("ReplyBox across a tab switch", () => {
  it("a box mounted anew while a publish runs shows it, cannot publish again, and gets the outcome", async () => {
    const kept = remoteView("p", crypto.randomUUID());
    let finish: (o: PublishOutcome) => void = () => undefined;
    const onPublish = vi.fn(() => new Promise<PublishOutcome>((resolve) => (finish = resolve)));
    const first = render(<Box kept={kept} onPublish={onPublish} />);
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish to github.com" }));
    first.unmount();

    render(<Box kept={kept} onPublish={onPublish} />);
    expect(screen.getByRole("button", { name: /Publishing to github.com/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();

    await act(async () => finish({ kind: "done", message: "Comment posted." }));
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Comment")).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("Comment posted.");
  });

  it("an unknown outcome reaches the box mounted anew, and its next preview warns", async () => {
    const kept = remoteView("p", crypto.randomUUID());
    let finish: (o: PublishOutcome) => void = () => undefined;
    const onPublish = () => new Promise<PublishOutcome>((resolve) => (finish = resolve));
    const first = render(<Box kept={kept} onPublish={onPublish} />);
    fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish to github.com" }));
    first.unmount();
    render(<Box kept={kept} onPublish={onPublish} />);
    await act(async () => finish({ kind: "unknown", message: "Result unknown." }));
    expect(screen.getByLabelText("Comment")).toHaveValue("hello");
    expect(screen.getByRole("alert")).toHaveTextContent("Result unknown.");
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("alert")).toHaveTextContent("may already be posted");
  });
});
