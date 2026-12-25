import { TextWithInfo } from "../ui/common/Info";

export function StateNote({ text, info }: { text: string; info?: string }) {
  return (
    <p className="widget__note">
      {info ? <TextWithInfo text={text} label={`About: ${text}`} info={info} /> : text}
    </p>
  );
}
