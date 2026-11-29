import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No real email is ever sent here: fetch and nodemailer are mocked.
vi.mock("nodemailer", () => ({ default: { createTransport: vi.fn(() => ({ sendMail: vi.fn(async () => ({ messageId: "smtp-1" })) })) } }));

const KEYS = ["RESEND_API_KEY", "BREVO_API_KEY", "EMAIL_USER", "EMAIL_PASS", "EMAIL_FROM"];
const saved: Record<string, string | undefined> = {};

async function load(env: Record<string, string>) {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, env);
    vi.resetModules();
    return import("./mail.service.js");
}

describe("mail.service", () => {
    beforeEach(() => {
        for (const k of KEYS) saved[k] = process.env[k];
        vi.spyOn(console, "log").mockImplementation(() => undefined);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        for (const k of KEYS) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("prefers Resend over HTTPS when RESEND_API_KEY is set", async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "re_1" }), { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);
        const m = await load({ RESEND_API_KEY: "re_test", EMAIL_USER: "a@gmail.com", EMAIL_PASS: "x", EMAIL_FROM: "news@xtincapital.com" });
        expect(m.emailProvider()).toBe("resend");
        await expect(m.sendEmail("reader@example.com", "Hi", "<p>Hi</p>")).resolves.toMatchObject({ service: "resend" });
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("https://api.resend.com/emails");
        expect(JSON.parse(String(init.body))).toMatchObject({ to: ["reader@example.com"], subject: "Hi" });
    });

    it("uses Brevo when only BREVO_API_KEY is set", async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messageId: "b1" }), { status: 201 }));
        vi.stubGlobal("fetch", fetchMock);
        const m = await load({ BREVO_API_KEY: "xkeysib-test" });
        expect(m.emailProvider()).toBe("brevo");
        await m.sendEmail("reader@example.com", "Hi", "<p>Hi</p>");
        expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("https://api.brevo.com/v3/smtp/email");
    });

    it("falls back to SMTP, and to nothing when unconfigured", async () => {
        expect((await load({ EMAIL_USER: "a@gmail.com", EMAIL_PASS: "x" })).emailProvider()).toBe("smtp");
        const none = await load({});
        expect(none.emailProvider()).toBe(null);
        await expect(none.sendEmail("r@example.com", "s", "h")).rejects.toThrow(/No email service configured/);
    });

    it("sendEmailToAll reports failures and the first reason", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("domain not verified", { status: 403 })));
        vi.useFakeTimers();
        const m = await load({ RESEND_API_KEY: "re_test" });
        const p = m.sendEmailToAll(["a@example.com", "b@example.com"], "s", "<p>h</p>");
        await vi.runAllTimersAsync();
        const r = await p;
        vi.useRealTimers();
        expect(r).toMatchObject({ successCount: 0, failCount: 2, provider: "resend" });
        expect(r.firstError).toMatch(/403: domain not verified/);
    });
});
