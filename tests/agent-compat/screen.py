"""What a terminal shows after a program's output: enough of one for Claude Code and Copilot CLI.

    python3 -I screen.py <output>

prints it as Claude Code's harness has it (claude-compat/drive.py).
"""
import re
import sys

CSI = re.compile(r"\x1b\[([?>=<]?)([\d;:]*)([ -/]*)([@-~])")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)")


class Screen:
    def __init__(self, width, height):
        self.width, self.height = width, height
        self.top, self.bottom = 0, height - 1
        self.row = self.column = 0
        self.clear()

    def clear(self):
        self.lines = [self.blank() for _ in range(self.height)]

    def blank(self):
        return [" "] * self.width

    def down(self):
        if self.row == self.bottom:
            self.lines.insert(self.bottom + 1, self.blank())
            self.lines.pop(self.top)
        else:
            self.row = min(self.height - 1, self.row + 1)

    def up(self):
        if self.row == self.top:
            self.lines.pop(self.bottom)
            self.lines.insert(self.top, self.blank())
        else:
            self.row = max(0, self.row - 1)

    def go(self, row, column):
        self.row = max(0, min(self.height - 1, row))
        self.column = max(0, min(self.width - 1, column))

    def feed(self, data):
        at = 0
        while at < len(data):
            char = data[at]
            if char == "\x1b":
                control = CSI.match(data, at)
                if control:
                    self.control(*control.groups())
                elif data[at + 1:at + 2] == "M":
                    self.up()
                found = control or OSC.match(data, at)
                at = found.end() if found else at + 2
                continue
            if char == "\r":
                self.column = 0
            elif char == "\n":
                self.down()
            elif char == "\b":
                self.column = max(0, self.column - 1)
            elif ord(char) >= 32:
                if self.column >= self.width:
                    self.column = 0
                    self.down()
                self.lines[self.row][self.column] = char
                self.column += 1
            at += 1

    def control(self, private, given, between, final):
        numbers = [int(n.split(":")[0] or 0) for n in given.split(";")]
        first, second = numbers[0], (numbers + [0])[1]
        if private == "?" and final in "hl" and first in (1049, 47, 1047):
            self.clear()
        if private or between:
            return
        n = first or 1
        row, column = self.row, self.column
        moves = {
            "A": (row - n, column),
            "B": (row + n, column),
            "C": (row, column + n),
            "D": (row, column - n),
            "E": (row + n, 0),
            "F": (row - n, 0),
            "G": (row, n - 1),
            "H": (n - 1, (second or 1) - 1),
            "f": (n - 1, (second or 1) - 1),
        }
        if final in moves:
            self.go(*moves[final])
        elif final == "r":
            self.top, self.bottom = n - 1, (second or self.height) - 1
            self.go(0, 0)
        elif final == "K":
            begin, end = [(column, self.width), (0, column + 1), (0, self.width)][first]
            self.lines[row][begin:end] = [" "] * (min(end, self.width) - begin)
        elif final == "J" and first == 0:
            self.lines[row][column:] = [" "] * (self.width - column)
            for below in range(row + 1, self.height):
                self.lines[below] = self.blank()
        elif final == "J" and first in (2, 3):
            self.clear()

    def text(self):
        return "\n".join("".join(line).rstrip() for line in self.lines).rstrip()


def shown(output, width, height):
    screen = Screen(width, height)
    screen.feed(output.decode("utf-8", "replace"))
    return screen.text()


if __name__ == "__main__":
    with open(sys.argv[1], "rb") as file:
        print(shown(file.read(), 120, 40))
