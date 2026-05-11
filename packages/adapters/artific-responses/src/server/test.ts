import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import { getAccessToken } from "./auth.js";

const DEFAULT_BASE_URL = "https://platform.dev.artific.nl/api/v1";

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((c) => c.level === "error")) return "fail";
  if (checks.some((c) => c.level === "warn")) return "warn";
  return "pass";
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = ctx.config ?? {};
  // Mirror execute.ts: fall back to container env vars when the agent's saved
  // config doesn't carry these (paperclip's onboarding wizard skips
  // adapter-specific fields, so newly hired agents start with empty config).
  const baseUrl = (
    nonEmpty(config.baseUrl) ??
    nonEmpty(process.env.ARTIFIC_BASE_URL) ??
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const orgApiKey =
    nonEmpty(config.orgApiKey) ?? nonEmpty(process.env.ARTIFIC_ORG_API_KEY);

  if (!orgApiKey) {
    checks.push({
      code: "config_missing_org_api_key",
      level: "error",
      message: "Adapter config is missing 'orgApiKey' and no ARTIFIC_ORG_API_KEY env var is set.",
      hint: "Set ARTIFIC_ORG_API_KEY in docker-compose.yml (preferred for the demo) or paste the key into the agent's Adapter configuration form.",
    });
    return { adapterType: "artific_responses", status: "fail", checks, testedAt: new Date().toISOString() };
  }

  try {
    const token = await getAccessToken({ baseUrl, orgApiKey, userId: "paperclip-env-test" });
    if (!token) {
      checks.push({ code: "auth_no_token", level: "error", message: "Login returned an empty access token." });
    } else {
      checks.push({ code: "auth_ok", level: "info", message: `Logged in to ${baseUrl}.` });
    }

    const modelsRes = await fetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!modelsRes.ok) {
      checks.push({
        code: "models_unreachable",
        level: "warn",
        message: `GET /models returned ${modelsRes.status} ${modelsRes.statusText}.`,
        hint: "Login worked, but the model registry could not be read. Inference may still work for hardcoded models.",
      });
    } else {
      checks.push({ code: "models_ok", level: "info", message: "Model registry reachable." });
    }
  } catch (err) {
    checks.push({
      code: "login_failed",
      level: "error",
      message: err instanceof Error ? err.message : String(err),
      hint: "Verify orgApiKey, that the org is active, and that baseUrl is reachable.",
    });
  }

  return {
    adapterType: "artific_responses",
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}
