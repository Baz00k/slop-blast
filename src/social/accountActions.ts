import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { Profile } from "../social-types";
import { SocialError, SupersededError } from "./client";
import type { SessionAccess } from "./session";

type AccountGate = { owner: string; epoch: number };
type Ceremonies = {
  supported: () => boolean;
  register: (
    options: PublicKeyCredentialCreationOptionsJSON,
  ) => Promise<unknown>;
  authenticate: (
    options: PublicKeyCredentialRequestOptionsJSON,
  ) => Promise<unknown>;
};

function assertCurrent(access: SessionAccess, epoch: number, owner?: string) {
  if (
    !access.alive ||
    access.epoch !== epoch ||
    access.session?.user?.id !== owner
  )
    throw new SupersededError();
}

/** A ceremony, not a UI operation: protected actions can call it without nesting run(). */
export async function authenticateAccount(
  access: SessionAccess,
  ceremonies: Ceremonies,
  username?: string,
  label?: string,
  expected?: AccountGate,
): Promise<AccountGate> {
  if (expected) assertCurrent(access, expected.epoch, expected.owner);
  if (!ceremonies.supported())
    throw new SocialError(
      "Passkeys aren't available here. Use a recent browser over HTTPS (or localhost).",
    );
  await access.prepareAuthentication();
  if (expected) assertCurrent(access, expected.epoch, expected.owner);
  const epoch = access.epoch;
  const owner = access.session?.user?.id;
  if (username && owner)
    throw new SocialError("Sign out before creating another account.");

  let response: unknown;
  if (username) {
    const options = await access.call<PublicKeyCredentialCreationOptionsJSON>(
      "register/options",
      "POST",
      { username },
    );
    assertCurrent(access, epoch, owner);
    response = await ceremonies.register(options);
  } else {
    const options = await access.call<PublicKeyCredentialRequestOptionsJSON>(
      "login/options",
      "POST",
      {},
    );
    assertCurrent(access, epoch, owner);
    response = await ceremonies.authenticate(options);
  }
  assertCurrent(access, epoch, owner);
  const result = await access.call<{ user: Profile; csrfToken: string }>(
    username ? "register/verify" : "login/verify",
    "POST",
    { response, ...(username && label?.trim() ? { label: label.trim() } : {}) },
  );
  assertCurrent(access, epoch, owner);
  // The server enforces UV and same-account verification. Also refuse to adopt a
  // different owner here, even if a malformed success response slips through.
  if (owner && result.user.id !== owner)
    throw new SocialError(
      "That passkey belongs to another account. Use a passkey for the signed-in account.",
    );
  access.adopt({ enabled: true, ...result });
  return { owner: result.user.id, epoch: access.epoch };
}

/** Retry only a mutation the server explicitly refused before performing it.
 * Never catch the second attempt: one denial can cause at most one ceremony and
 * one replay of the original closure, with its original target and payload.
 */
export async function withRecentAuthentication<T>(
  access: SessionAccess,
  action: () => Promise<T>,
  reauthenticate: (expected: AccountGate) => Promise<AccountGate>,
): Promise<T> {
  const owner = access.session?.user?.id;
  const epoch = access.epoch;
  try {
    return await action();
  } catch (error) {
    if (
      !(error instanceof SocialError) ||
      error.status !== 403 ||
      error.code !== "RECENT_AUTH_REQUIRED"
    )
      throw error;
    assertCurrent(access, epoch, owner);
    if (!owner) throw new SupersededError();
    const verified = await reauthenticate({ owner, epoch });
    if (verified.owner !== owner) throw new SupersededError();
    assertCurrent(access, verified.epoch, owner);
    return action();
  }
}
