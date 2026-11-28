// One diagram of each common Mermaid type, for the frozen-prototype checks (F-T-M3-09-02): parsed in Node with
// Object.prototype frozen (tests/frozenPrototypeRuntime.test.ts) and drawn in the app (e2e/specs/m3.e2e.ts).
export const DIAGRAMS: Record<string, string> = {
  flowchart: "graph TD; A-->B",
  sequence: "sequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello",
  class: "classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  Animal <|-- Duck",
  state: "stateDiagram-v2\n  [*] --> Still\n  Still --> Moving\n  Moving --> [*]",
  er: "erDiagram\n  CUSTOMER ||--o{ ORDER : places",
  journey: "journey\n  title Day\n  section Work\n    Code: 5: Me",
  gantt:
    "gantt\n  dateFormat YYYY-MM-DD\n  title Plan\n  section A\n  Task :a1, 2026-01-01, 3d\n  Next :after a1, 2d",
  pie: 'pie title Pets\n  "Dogs" : 3\n  "Cats" : 2',
  quadrant:
    "quadrantChart\n  title Q\n  x-axis Low --> High\n  y-axis Low --> High\n  A: [0.3, 0.6]",
  requirement:
    "requirementDiagram\n  requirement r1 {\n    id: 1\n    text: works\n    risk: low\n    verifymethod: test\n  }",
  gitGraph: "gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  merge dev",
  c4: 'C4Context\n  Person(u, "User")\n  System(s, "System")\n  Rel(u, s, "Uses")',
  mindmap: "mindmap\n  root((Root))\n    A\n    B",
  timeline: "timeline\n  title History\n  2025 : Start\n  2026 : Kodare",
  sankey: "sankey-beta\nA,B,10\nA,C,5",
  xychart: 'xychart-beta\n  x-axis [a, b, c]\n  y-axis "N" 0 --> 10\n  bar [1, 5, 3]',
  block: "block-beta\n  columns 2\n  a b",
  packet: 'packet-beta\n  0-15: "Source"\n  16-31: "Target"',
  kanban: "kanban\n  todo[Todo]\n    t1[Write tests]\n  done[Done]",
  architecture:
    "architecture-beta\n  group api(cloud)[API]\n  service db(database)[DB] in api\n  service srv(server)[Server] in api\n  db:L -- R:srv",
  radar: "radar-beta\n  axis a, b, c\n  curve x{1, 2, 3}",
  treemap: 'treemap-beta\n"Root"\n    "A": 10\n    "B": 20',
  info: "info",
};
