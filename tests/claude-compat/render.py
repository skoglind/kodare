"""A minimal VT renderer (enough for Ink's output): prints the final 40x120 screen of a raw PTY capture."""
import re, sys

W, H = 120, 40
data = open(sys.argv[1], "rb").read().decode("utf-8", "replace")
scr = [[" "] * W for _ in range(H)]
alt = None
r = c = 0
i = 0
csi = re.compile(r"\x1b\[([?>=]?)([\d;]*)([ -/]*)([@-~])")
osc = re.compile(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)")


def scroll():
    scr.pop(0)
    scr.append([" "] * W)


while i < len(data):
    ch = data[i]
    if ch == "\x1b":
        m = csi.match(data, i)
        if m:
            priv, args, _, fin = m.groups()
            nums = [int(x) if x else 0 for x in args.split(";")] if args else []
            n = nums[0] if nums and nums[0] else 1
            if priv == "":
                if fin == "A": r = max(0, r - n)
                elif fin == "B": r = min(H - 1, r + n)
                elif fin == "C": c = min(W - 1, c + n)
                elif fin == "D": c = max(0, c - n)
                elif fin == "G": c = min(W - 1, n - 1)
                elif fin == "E": r = min(H - 1, r + n); c = 0
                elif fin == "F": r = max(0, r - n); c = 0
                elif fin in "Hf":
                    r = min(H - 1, (nums[0] if nums and nums[0] else 1) - 1)
                    c = min(W - 1, (nums[1] if len(nums) > 1 and nums[1] else 1) - 1)
                elif fin == "K":
                    mode = nums[0] if nums else 0
                    rng = range(c, W) if mode == 0 else range(0, c + 1) if mode == 1 else range(W)
                    for x in rng: scr[r][x] = " "
                elif fin == "J":
                    mode = nums[0] if nums else 0
                    if mode == 0:
                        for x in range(c, W): scr[r][x] = " "
                        for y in range(r + 1, H): scr[y] = [" "] * W
                    elif mode in (2, 3):
                        for y in range(H): scr[y] = [" "] * W
            elif priv == "?" and fin in "hl" and nums and nums[0] in (1049, 47, 1047):
                for y in range(H): scr[y] = [" "] * W
            i = m.end()
            continue
        m = osc.match(data, i)
        if m:
            i = m.end()
            continue
        i += 2
        continue
    if ch == "\r": c = 0
    elif ch == "\n":
        if r == H - 1: scroll()
        else: r += 1
    elif ch == "\b": c = max(0, c - 1)
    elif ord(ch) >= 32:
        if c >= W:
            c = 0
            if r == H - 1: scroll()
            else: r += 1
        scr[r][c] = ch
        c += 1
    i += 1
print("\n".join("".join(l).rstrip() for l in scr).rstrip())
