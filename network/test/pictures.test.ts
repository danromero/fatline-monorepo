import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { generatedPicture, pictureInput, pictureLetterSize } from "../src/protocol/pictures.ts";

// The same file apple/Tests/GeneratedPictureTests.swift reads, so the web app and the iPhone draw alike.
const { vectors } = JSON.parse(readFileSync(new URL("picture-vectors.json", import.meta.url), "utf8")) as {
  vectors: { input: string; hash: number; hueA: number; hueB: number; start: string; end: string; letter: string }[];
};

describe("generated pictures", () => {
  test("every vector's hash, hues, colors and letter", () => {
    assert.ok(vectors.length >= 12);
    for (const vector of vectors) {
      assert.deepEqual(generatedPicture(vector.input), {
        hash: vector.hash,
        hues: [vector.hueA, vector.hueB],
        colors: [vector.start, vector.end],
        letter: vector.letter,
      }, vector.input);
    }
  });

  test("the end's hue is 30 to 89 degrees on from the start's", () => {
    for (const { hueA, hueB } of vectors) {
      const apart = (hueB - hueA + 360) % 360;
      assert.ok(apart >= 30 && apart < 90, `${hueA} → ${hueB}`);
    }
  });

  test("the input is the username lowercased, or the member number without one", () => {
    assert.equal(pictureInput("DWR", 3), "dwr");
    assert.equal(pictureInput(undefined, 1000000000001), "1000000000001");
    assert.equal(pictureInput("", 42), "42");
    assert.equal(pictureInput(null, 7n), "7");
  });

  test("the letter is 0.42 of the circle, to a whole pixel", () => {
    assert.deepEqual([24, 32, 40, 44, 64, 96].map(pictureLetterSize), [10, 13, 17, 18, 27, 40]);
  });
});
