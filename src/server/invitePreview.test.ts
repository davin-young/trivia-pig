import { beforeEach, describe, expect, it, vi } from "vitest";

const findByCode = vi.hoisted(() => vi.fn());
vi.mock("./live", () => ({ getManager: () => ({ findByCode }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-client-ip": "10.0.0.1" }) }));

import { invitePreview } from "./invitePreview";

describe("invitePreview", () => {
  beforeEach(() => {
    findByCode.mockReset();
    findByCode.mockResolvedValue({ code: "ABCDE", boardTitle: "Pig Trivia", status: "LOBBY" });
  });

  it("names the game behind a room code", async () => {
    expect(await invitePreview("abcde")).toEqual({
      title: "Join Pig Trivia on Trivia Pig",
      description: "Room code ABCDE. Open this on your phone, no app or account.",
    });
  });

  it("never looks up a watch token or anything else that is not a room code", async () => {
    for (const code of ["cm1234567890abcdefghijklmnopqrstuvwxyz1234567890", "ABCDEFG", "ABC", "AB-DE", ""]) expect(await invitePreview(code)).toBeNull();
    expect(findByCode).not.toHaveBeenCalled();
  });

  it("says nothing about a finished or unknown game", async () => {
    findByCode.mockResolvedValueOnce({ code: "ABCDE", boardTitle: "Pig Trivia", status: "FINISHED" });
    expect(await invitePreview("ABCDE")).toBeNull();
    findByCode.mockResolvedValueOnce(null);
    expect(await invitePreview("ABCDE")).toBeNull();
  });

  it("stops answering an address that tries many codes", async () => {
    for (let i = 0; i < 130; i++) await invitePreview("ABCDE");
    expect(await invitePreview("ABCDE")).toBeNull();
  });
});
