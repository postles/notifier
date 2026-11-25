import { describe, expect, it } from "vitest"

import { encrypt } from "./encrypt"

const b64 = (value: string) => Buffer.from(value, "base64url")

describe("encrypt", () => {
  it("reproduces the RFC 8291 appendix A message byte for byte", () => {
    const body = encrypt(
      Buffer.from("When I grow up, I want to be a watermelon"),
      {
        p256dh: b64(
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        ),
        auth: b64("BTBZMqHH6r4Tts7J_aSIgg"),
      },
      {
        salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
        privateKey: b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      },
    )

    expect(body).toEqual(
      Buffer.concat([
        b64(
          "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
        ),
        b64(
          "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
        ),
      ]),
    )
  })
})
