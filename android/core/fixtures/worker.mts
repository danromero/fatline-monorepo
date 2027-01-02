import { createInterface } from "node:readline";
import { startNetwork, TEST_PNG, ADMIN_CODE } from "../../../network/client/local.ts";
import { answerForApp } from "../../../network/web/src/lib/account.ts";
import { SoftPasskey } from "../../../network/client/passkey.ts";

// Local Miniflare only. The test talks directly to the Worker. stdin/stdout models the authenticator.
const network = await startNetwork({ vars: { PQ_REQUIRED: "on", ADMIN_CODE } });
const origin = "http://" + network.host;
let key: SoftPasskey | undefined;
function answer(value: unknown) {
  process.stdout.write("fixture " + JSON.stringify(value) + "\n");
}
try {
  answer({ port: Number(new URL(origin).port), invite: ADMIN_CODE, png: Buffer.from(TEST_PNG).toString("base64") });
  for await (const line of createInterface({ input: process.stdin })) {
    const options = JSON.parse(line);
    const challenge = Buffer.from(options.challenge, "base64url");
    if (options.user) {
      const made = SoftPasskey.make({
        rpId: options.rp.id, userId: Buffer.from(options.user.id, "base64url"), challenge, origin,
      });
      key = made.passkey;
      answer({ id: made.response.id, response: made.response });
    } else {
      // Exercise the real web handoff rather than reimplementing URL serialization.
      const bytes = (value: string) => Uint8Array.from(Buffer.from(value, "base64url")).buffer;
      const url = await answerForApp({
        create: async () => { throw new Error("Unexpected create"); },
        get: async ({ publicKey }) => {
          if (publicKey?.rpId !== "localhost" || publicKey.userVerification !== "required") {
            throw new Error("Credential request lost its binding");
          }
          const data = key!.use({ challenge: new Uint8Array(publicKey.challenge as ArrayBuffer), origin });
          return { rawId: bytes(data.id), response: {
            clientDataJSON: bytes(data.clientDataJSON), authenticatorData: bytes(data.authenticatorData),
            signature: bytes(data.signature),
          } } as unknown as Credential;
        },
      }, network.host, options.challenge);
      answer({ url });
    }
  }
} finally {
  await network.stop();
}
