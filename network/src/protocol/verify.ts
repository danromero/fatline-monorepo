import { ed25519 } from "@noble/curves/ed25519.js";
import { accountText, deviceText, linkText, networkKeyText, sessionText } from "./approvals.ts";
import { fromHex } from "./protobuf.ts";

/** Checks for the signatures in docs/NETWORK.md. */

const encoder = new TextEncoder();

function verifyText(signature: string, text: string, publicKey: Uint8Array) {
  const bytes = fromHex(signature);
  if (bytes?.length !== 64 || publicKey.length !== 32) return false;
  try {
    return ed25519.verify(bytes, encoder.encode(text), publicKey);
  } catch {
    return false;
  }
}

export function networkApprovalIsValid(host: string, fid: number, deviceKey: Uint8Array, networkKey: Uint8Array, approval: { issued: number; signature: string }) {
  return verifyText(approval.signature, networkKeyText(host, fid, networkKey, approval.issued), deviceKey);
}

export function accountSignatureIsValid(host: string, username: string, deviceKey: Uint8Array, issued: number, signature: string) {
  return verifyText(signature, accountText(host, username, deviceKey, issued), deviceKey);
}

export function deviceSignatureIsValid(host: string, deviceKey: Uint8Array, request: string, signature: string) {
  return verifyText(signature, deviceText(host, deviceKey, request), deviceKey);
}

export function sessionSignatureIsValid(host: string, fid: number, networkKey: Uint8Array, issued: number, nonce: string, signature: string) {
  return verifyText(signature, sessionText(host, fid, issued, nonce), networkKey);
}

export function linkSignatureIsValid(host: string, networkKey: Uint8Array, issued: number, nonce: string, signature: string) {
  return verifyText(signature, linkText(host, networkKey, issued, nonce), networkKey);
}
