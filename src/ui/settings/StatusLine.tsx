import { visible } from "../../text/visible";
import type { StatusNote } from "./statusNote";

export function StatusLine({
  note,
  as: Tag = "p",
  className = "",
}: {
  note: StatusNote;
  as?: "p" | "span";
  className?: string;
}) {
  const { error } = note;
  return (
    <Tag
      className={`settings__status${className && ` ${className}`}${error ? " error-line" : ""}`}
      role={error ? "alert" : "status"}
    >
      {visible(note.text)}
    </Tag>
  );
}
