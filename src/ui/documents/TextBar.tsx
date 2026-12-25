import { Button } from "../common/Button";
import { Dropdown } from "../common/Dropdown";
import type { DocMode } from "../../state/documents";
import { describeRules, type WhitespaceRules } from "../../state/whitespace";
import { CSV_DELIMITERS } from "./csv";
import { indentationLabel, indentSourceLabel, type Indentation } from "./indentation";

export function TextBar({
  mode,
  inEditor,
  editing,
  indentation,
  rules,
  wrap,
  onWrap,
  onFormat,
  delimiter,
  sniffed,
  onDelimiter,
}: {
  mode: DocMode;
  inEditor: boolean;
  editing: boolean;
  indentation: Indentation;
  rules: WhitespaceRules | null;
  wrap: boolean;
  onWrap: (on: boolean) => void;
  onFormat: () => void;
  delimiter: string;
  sniffed: string;
  onDelimiter: (delimiter: string) => void;
}) {
  return (
    <>
      {mode === "table" && (
        <div className="documents__options" role="group" aria-label="Table">
          <span aria-hidden="true">Separator</span>
          <Dropdown
            label="Separator"
            value={delimiter}
            onChange={onDelimiter}
            options={CSV_DELIMITERS.map((d) => ({
              value: d.delimiter,
              label: `${d.label}${d.delimiter === sniffed ? " (detected)" : ""}`,
            }))}
          />
        </div>
      )}
      {inEditor && (
        <div className="documents__options" role="group" aria-label="Editor">
          {editing && (
            <span className="documents__indent">
              {indentationLabel(indentation)}
              {indentSourceLabel(indentation)}
            </span>
          )}
          {rules !== null && (
            <Button
              kind="quiet"
              title={`Apply .editorconfig: ${describeRules(rules)}`}
              onClick={onFormat}
            >
              Format
            </Button>
          )}
          <Button kind="quiet" aria-pressed={wrap} onClick={() => onWrap(!wrap)}>
            Wrap
          </Button>
        </div>
      )}
    </>
  );
}
