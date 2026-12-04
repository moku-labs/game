import { afterEach, describe, expect, it, vi } from "vitest";
import { BOX_FAMILY, type SdfBatchStage, sdfBatchStage } from "../sdf-text-stage";

// ---------------------------------------------------------------------------
// Unit test against the real pixi.js module, no GPU: the vertices of a label without a gradient (F286). The numbers were
// taken at a58fdb74, before gradients existed: a plain label packs the same bytes as then.
// ---------------------------------------------------------------------------

/**
 * Two plain labels as a58fdb74 packed them, as 32-bit words, one vertex a row: x, y, u, v, colour, texture id and
 * rounding, distance. Taken before the change of F286 touched the source.
 */
const PLAIN_VERTICES = [
  [
    0x41_20_00_00, 0x41_ee_00_00, 0x00_00_00_00, 0x00_00_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_26_00_00, 0x41_ee_00_00, 0x3f_80_00_00, 0x00_00_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_20_00_00, 0x41_f1_00_00, 0x00_00_00_00, 0x3f_80_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_26_00_00, 0x41_f1_00_00, 0x3f_80_00_00, 0x3f_80_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_8c_00_00, 0x41_ee_00_00, 0x00_00_00_00, 0x00_00_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_8f_00_00, 0x41_ee_00_00, 0x3f_80_00_00, 0x00_00_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_8c_00_00, 0x41_f1_00_00, 0x00_00_00_00, 0x3f_80_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0x41_8f_00_00, 0x41_f1_00_00, 0x3f_80_00_00, 0x3f_80_00_00, 0xff_ff_ff_ff, 0x00_00_00_00,
    0x40_86_66_66
  ],
  [
    0xc0_b4_cc_cd, 0x42_06_33_33, 0x00_00_00_00, 0x00_00_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x41_7f_33_33, 0x42_19_66_66, 0x3d_80_00_00, 0x00_00_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0xc1_bd_33_33, 0x42_c7_19_9a, 0x00_00_00_00, 0x3e_20_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0xc0_03_33_33, 0x42_d0_b3_33, 0x3d_80_00_00, 0x3e_20_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x41_8a_66_66, 0x42_44_99_9a, 0x3d_a0_00_00, 0x3d_00_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x42_06_00_00, 0x42_53_00_00, 0x3e_00_00_00, 0x3d_00_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x41_30_00_00, 0x42_90_80_00, 0x3d_a0_00_00, 0x3d_b0_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x41_d9_99_9a, 0x42_97_b3_33, 0x3e_00_00_00, 0x3d_b0_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x42_04_33_33, 0x42_8c_4c_cd, 0x3e_20_00_00, 0x3d_80_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x42_65_66_66, 0x42_97_19_9a, 0x3e_68_00_00, 0x3d_80_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x41_b2_00_00, 0x42_db_80_00, 0x3e_20_00_00, 0x3e_20_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ],
  [
    0x42_3a_33_33, 0x42_e6_4c_cd, 0x3e_68_00_00, 0x3e_20_00_00, 0x7f_26_33_33, 0x00_01_00_00,
    0x41_8a_93_3c
  ]
];

/** The stage of the running test, removed from Pixi's registry after it. */
let stage: SdfBatchStage | undefined;

afterEach(() => {
  stage?.remove();
  stage = undefined;
  vi.unstubAllGlobals();
});

describe("a label without a gradient", () => {
  // Bug: the gradient work moves a plain label's vertex, rounds its colour another way or cuts its glyphs.
  it("packs the same vertices, byte for byte, as before gradients existed", () => {
    stage = sdfBatchStage(2.8);

    const plain = stage.label("12", { size: 24 });
    const boxed = stage.label("abg", {
      size: 48,
      family: BOX_FAMILY,
      fill: 0x33_66_99,
      letterSpacing: 1.5
    });

    plain.groupTransform.set(0.5, 0, 0, 0.5, 10, 20);
    boxed.groupTransform.set(0.9, 0.2, -0.3, 1.1, -7, 33.25);
    boxed.groupColor = 0x40_80_ff;
    boxed.groupAlpha = 0.5;

    const set = stage.build([plain, boxed]);

    stage.draw(set);

    const { attributeBuffer, attributeSize } = stage.sdfBatcher(set);
    const words = [...attributeBuffer.uint32View.subarray(0, attributeSize)];

    expect(words).toEqual(PLAIN_VERTICES.flat());
  });

  // Bug: the short way of an upright label packs another edge than the roots do: a mirrored one gets a negative edge,
  // which the shader reads as a soft one, or the last bit of a still label changes when it turns.
  it("packs the same edge upright as by the roots, mirrored too", () => {
    stage = sdfBatchStage(2.8);

    const upright = stage.label("1", { size: 37 });

    for (const [a, d] of [
      [-1, 1],
      [0.1, -0.7],
      [1.000_000_1, 0.333_333],
      [2.8, 3.14]
    ] as const) {
      upright.groupTransform.set(a, 0, 0, d, 0, 0);

      const set = stage.build([upright]);

      stage.draw(set);

      const root = Math.hypot(a, 0) + Math.hypot(0, d);

      expect(stage.sdfBatcher(set).attributeBuffer.float32View[6]).toBe(
        Math.fround((((4 * 37) / 32) * root * 2.8) / 2)
      );
    }
  });
});
