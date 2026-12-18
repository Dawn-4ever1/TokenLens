import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TipProvider } from "@/components/ui";
import { app } from "@/lib/api";
import { ApiError, type LeaderboardProfile } from "@/lib/types";
import { LeaderboardActionDialog } from "./LeaderboardIdentity";
import * as profiles from "./leaderboardProfile";

const published: LeaderboardProfile = {
  provider: "custom", publicId: "TLID-0123456789AB", displayName: "Oak", avatar: null,
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const select = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));

function dialog(action: "privacy" | "join", onRequireAuth = vi.fn()) {
  return (
    <TipProvider>
      <LeaderboardActionDialog
        action={action}
        source={{ server: "https://example.test", email: "mock@example.test" }}
        supportsProfiles supportsToolUsage
        currentAlias={action === "join" ? null : "TL-0123456789"}
        currentProfile={action === "join" ? null : published}
        currentShareTools={false} busy={false} error={null}
        onClose={vi.fn()} onClearError={vi.fn()} onRequireAuth={onRequireAuth} onConfirm={vi.fn()}
      />
    </TipProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("only retries a failed privacy preview explicitly, not on a same-account refresh", async () => {
  const preview = vi.spyOn(app, "leaderboardPreview")
    .mockRejectedValueOnce(new ApiError("bad_request", 422))
    .mockResolvedValue(published);
  const { rerender } = render(dialog("privacy"));
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(button("更新资料"));
  await screen.findByRole("alert");
  rerender(dialog("privacy"));
  expect(preview).toHaveBeenCalledTimes(1);
  expect(button("保存").disabled).toBe(true);
  fireEvent.click(button("重试"));
  await screen.findByRole("textbox");
  expect(preview).toHaveBeenCalledTimes(2);
  expect(button("保存").disabled).toBe(false);
});

it("ignores late preview errors after keeping the published profile or closing", async () => {
  const auth = vi.fn();
  let reject!: (error: ApiError) => void;
  const preview = vi.spyOn(app, "leaderboardPreview").mockImplementation(
    () => new Promise((_, fail) => { reject = fail; }),
  );
  const { rerender, unmount } = render(dialog("privacy", auth));
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(button("更新资料"));
  expect(button("保存").disabled).toBe(true);
  rerender(dialog("privacy", auth));
  expect(preview).toHaveBeenCalledTimes(1);
  fireEvent.click(button("保留现有身份"));
  await act(async () => reject(new ApiError("unauthorized", 401)));
  expect(auth).not.toHaveBeenCalled();
  expect(button("保存").disabled).toBe(false);
  fireEvent.click(button("更新资料"));
  unmount();
  await act(async () => reject(new ApiError("unauthorized", 401)));
  expect(auth).not.toHaveBeenCalled();
});

function delayAvatar() {
  vi.spyOn(app, "leaderboardPreview").mockResolvedValue(published);
  let finish!: (url: string) => void;
  vi.spyOn(profiles, "processAvatarFile").mockReturnValue(new Promise(resolve => { finish = resolve; }));
  return () => act(async () => finish("data:image/jpeg;base64,AAAA"));
}

async function chooseAvatar() {
  fireEvent.change(await screen.findByTestId("leaderboard-avatar-input"), {
    target: { files: [new File([""], "avatar.png")] },
  });
}

it("blocks a sharing edit during avatar processing and ignores a discarded upload", async () => {
  const finish = delayAvatar();
  render(dialog("privacy"));
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(button("更新资料"));
  await chooseAvatar();
  expect(button("保存").disabled).toBe(true);
  fireEvent.click(button("保留现有身份"));
  expect(button("保存").disabled).toBe(false);
  fireEvent.click(button("更新资料"));
  await screen.findByRole("textbox");
  await finish();
  expect(button("选择头像")).toBeTruthy();
  fireEvent.click(screen.getByRole("switch"));
  expect(button("保存").disabled).toBe(true);
});

it("keeps a join avatar in progress across an anonymous/public round trip", async () => {
  const finish = delayAvatar();
  render(dialog("join"));
  select("公开");
  await chooseAvatar();
  expect(button("确认加入").disabled).toBe(true);
  select("匿名");
  expect(button("确认加入").disabled).toBe(true);
  select("公开");
  expect(button("确认加入").disabled).toBe(true);
  await finish();
  expect(button("确认加入").disabled).toBe(false);
  expect(button("更换头像")).toBeTruthy();
});
