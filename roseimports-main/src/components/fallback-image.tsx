"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";

/**
 * next/image que tenta o otimizador da Vercel primeiro e, se ele falhar
 * (ex.: 402 quando a cota de otimização do plano Hobby acaba), carrega o
 * arquivo original direto da origem. Só chama `onFinalError` se o
 * original também falhar.
 *
 * Assim, o que já está no cache do otimizador continua leve, e só as
 * imagens que falham passam a vir da origem.
 */
export function FallbackImage({
  onFinalError,
  unoptimized = false,
  ...props
}: Omit<ImageProps, "onError"> & { onFinalError?: () => void }) {
  const src = typeof props.src === "string" ? props.src : null;
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const useOriginal = unoptimized || (src !== null && fallbackSrc === src);

  return (
    // eslint-disable-next-line jsx-a11y/alt-text -- alt vem nas props
    <Image
      {...props}
      unoptimized={useOriginal}
      onError={() => {
        if (!useOriginal && src !== null) setFallbackSrc(src);
        else onFinalError?.();
      }}
    />
  );
}
