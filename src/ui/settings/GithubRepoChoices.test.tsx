// TASK-000031 — the GitHub widget's repositories in a project's settings: a checkbox for each github.com repository
// found under the project folder, the root's ticked while `workspace.github.repos` is unset, at most 5, a ticked one
// no longer found still listed to untick, and "Use the project folder's own" removing the key.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GithubRepos } from "../../ipc/types";
import { GITHUB_REPOS_MAX, GithubRepoChoices } from "./ProjectSettings";

const found = (
  repos: { repo: string; folders: string[]; root?: boolean }[],
  over: Partial<Extract<GithubRepos, { kind: "found" }>> = {},
): GithubRepos => ({
  kind: "found",
  repos: repos.map((r) => ({ root: false, ...r })),
  truncated: false,
  unreadable: 0,
  ...over,
});

async function shown(answer: GithubRepos | Error, ticked: string[] | null) {
  const read = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const onSave = vi.fn();
  render(<GithubRepoChoices projectId="p1" read={read} ticked={ticked} onSave={onSave} />);
  await act(async () => undefined);
  return { read, onSave };
}

const box = (repo: string) => screen.getByRole("checkbox", { name: `Show ${repo}` });

describe("GithubRepoChoices", () => {
  it("lists every repository found, the root's ticked while nothing is set", async () => {
    const { read, onSave } = await shown(
      found([
        { repo: "octo/hello", folders: [""], root: true },
        { repo: "octo/lib", folders: ["libs/lib", "copy"] },
      ]),
      null,
    );
    expect(read).toHaveBeenCalledWith("p1");
    expect(box("octo/hello")).toBeChecked();
    expect(box("octo/lib")).not.toBeChecked();
    expect(screen.getByText("in the project folder")).toBeInTheDocument();
    expect(screen.getByText("in libs/lib, copy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use the project folder's own" })).toBeNull();
    fireEvent.click(box("octo/lib"));
    expect(onSave).toHaveBeenLastCalledWith(["octo/hello", "octo/lib"]);
  });

  it("writes the ticked list; unticking all writes an empty one; the root's own removes the key", async () => {
    const { onSave } = await shown(
      found([
        { repo: "octo/hello", folders: [""], root: true },
        { repo: "octo/lib", folders: ["lib"] },
      ]),
      ["OCTO/lib"],
    );
    expect(box("octo/hello")).not.toBeChecked();
    expect(box("octo/lib")).toBeChecked();
    fireEvent.click(box("octo/lib"));
    expect(onSave).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole("button", { name: "Use the project folder's own" }));
    expect(onSave).toHaveBeenLastCalledWith(null);
  });

  it("a ticked repository no longer found is listed to untick", async () => {
    const { onSave } = await shown(found([{ repo: "octo/hello", folders: [""] }]), ["gone/away"]);
    expect(box("gone/away")).toBeChecked();
    expect(screen.getByText(/no longer found under the project/)).toBeInTheDocument();
    fireEvent.click(box("gone/away"));
    expect(onSave).toHaveBeenLastCalledWith([]);
  });

  it(`at most ${GITHUB_REPOS_MAX}: the others cannot be ticked`, async () => {
    const names = Array.from({ length: GITHUB_REPOS_MAX + 1 }, (_, i) => `octo/r${i}`);
    await shown(
      found(names.map((repo) => ({ repo, folders: [repo.slice(5)] }))),
      names.slice(0, GITHUB_REPOS_MAX),
    );
    expect(box(`octo/r${GITHUB_REPOS_MAX}`)).toBeDisabled();
    expect(box("octo/r0")).toBeEnabled();
  });

  it("says when the search stopped at its limits, a remote could not be read, or none is on github.com", async () => {
    await shown(found([], { truncated: true, unreadable: 2 }), null);
    expect(
      screen.getByText(/No Git repository under the project has a github.com remote/),
    ).toBeInTheDocument();
    expect(screen.getByText(/stopped at its limits/)).toBeInTheDocument();
    expect(screen.getByText(/remotes of 2 repositories/)).toBeInTheDocument();
  });

  it("no Git, or a failure, is said; Look again asks again", async () => {
    const { read } = await shown({ kind: "gitMissing" }, null);
    expect(screen.getByRole("alert")).toHaveTextContent("Git was not found on PATH");
    fireEvent.click(screen.getByRole("button", { name: "Look again" }));
    await act(async () => undefined);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a failed read says why", async () => {
    await shown(new Error("boom"), null);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not look for repositories");
  });
});
