// Real WebAuthn test authenticator: production verification is never mocked.
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import type { SocialApi } from "./social.server";

const digest = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest();
export class TestPasskey {
  readonly id = randomBytes(32);
  readonly keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  userHandle = "";
  counter = 0;
  registration(
    options: PublicKeyCredentialCreationOptionsJSON,
    origin: string,
    flags = 0x45,
  ): RegistrationResponseJSON {
    this.userHandle = options.user.id;
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ]),
    );
    const count = Buffer.alloc(4);
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(this.id.length);
    const authData = Buffer.concat([
      digest(options.rp.id!),
      Buffer.from([flags]),
      count,
      Buffer.alloc(16),
      idLength,
      this.id,
      cose,
    ]);
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as Parameters<typeof isoCBOR.encode>[0],
    );
    return {
      id: this.id.toString("base64url"),
      rawId: this.id.toString("base64url"),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: Buffer.from(
          JSON.stringify({
            type: "webauthn.create",
            challenge: options.challenge,
            origin,
            crossOrigin: false,
          }),
        ).toString("base64url"),
        attestationObject: Buffer.from(attestation).toString("base64url"),
        transports: ["internal"],
      },
      clientExtensionResults: { credProps: { rk: true } },
    };
  }
  authentication(
    options: PublicKeyCredentialRequestOptionsJSON,
    origin: string,
    changes: {
      flags?: number;
      userHandle?: string;
      counter?: number;
      challenge?: string;
      rpID?: string;
    } = {},
  ): AuthenticationResponseJSON {
    const counter = changes.counter ?? ++this.counter;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const authData = Buffer.concat([
      digest(changes.rpID ?? options.rpId!),
      Buffer.from([changes.flags ?? 0x05]),
      count,
    ]);
    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: changes.challenge ?? options.challenge,
        origin,
        crossOrigin: false,
      }),
    );
    return {
      id: this.id.toString("base64url"),
      rawId: this.id.toString("base64url"),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: clientData.toString("base64url"),
        authenticatorData: authData.toString("base64url"),
        signature: sign(
          "sha256",
          Buffer.concat([authData, digest(clientData)]),
          this.keys.privateKey,
        ).toString("base64url"),
        userHandle: changes.userHandle ?? this.userHandle,
      },
      clientExtensionResults: {},
    };
  }
}
export class TestActor {
  cookie = "";
  csrfToken = "";
  user: { id: string; username: string } | null = null;
  constructor(readonly api: SocialApi) {}
  request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return this.api.handle(
      new Request(`${this.api.config.origin}/api/social/${path}`, {
        method,
        headers: {
          ...(this.cookie ? { Cookie: this.cookie } : {}),
          ...(method !== "GET"
            ? {
                Origin: this.api.config.origin,
                "Content-Type": "application/json",
                "x-csrf-token": this.csrfToken,
              }
            : {}),
          ...headers,
        },
        ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
      }),
    );
  }
  capture(response: Response) {
    const jar = new Map(
      this.cookie
        .split("; ")
        .filter(Boolean)
        .map((cookie) => {
          const separator = cookie.indexOf("=");
          return [cookie.slice(0, separator), cookie.slice(separator + 1)];
        }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!;
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      if (/;\s*Max-Age=0(?:;|$)/i.test(cookie)) jar.delete(name);
      else jar.set(name, pair.slice(separator + 1));
    }
    this.cookie = [...jar]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }
  async init() {
    let response = await this.request("GET", "session");
    let result = await response.clone().json();
    if (result.enabled && !result.csrfToken) {
      response = await this.request("POST", "session", {});
      result = await response.clone().json();
    }
    this.capture(response);
    this.csrfToken = result.csrfToken;
    this.user = result.user;
    return response;
  }
  async register(name = "Player_one", passkey = new TestPasskey()) {
    if (!this.cookie) await this.init();
    const optionsResponse = await this.request("POST", "register/options", {
      username: name,
    });
    if (optionsResponse.status !== 200)
      throw new Error(JSON.stringify(await optionsResponse.json()));
    const options = await optionsResponse.json();
    const response = await this.request("POST", "register/verify", {
      response: passkey.registration(options, this.api.config.origin),
    });
    if (response.status !== 200)
      throw new Error(JSON.stringify(await response.json()));
    this.capture(response);
    const result = await response.json();
    this.csrfToken = result.csrfToken;
    this.user = result.user;
    return passkey;
  }
  async login(passkey: TestPasskey) {
    if (!this.cookie) await this.init();
    const optionsResponse = await this.request("POST", "login/options");
    if (optionsResponse.status !== 200)
      throw new Error(JSON.stringify(await optionsResponse.json()));
    const response = await this.request("POST", "login/verify", {
      response: passkey.authentication(
        await optionsResponse.json(),
        this.api.config.origin,
      ),
    });
    if (response.status === 200) {
      this.capture(response);
      const result = await response.clone().json();
      this.csrfToken = result.csrfToken;
      this.user = result.user;
    }
    return response;
  }
}
