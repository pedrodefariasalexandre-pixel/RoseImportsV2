/**
 * Monitor das imagens do site em produção.
 *
 * Detecta o incidente de 2026-12-01: o otimizador da Vercel (/_next/image)
 * respondendo 402 quando a cota do plano Hobby acaba, e imagens do bucket
 * product-images que não respondem 200.
 *
 * Uso: npx tsx scripts/monitor-images.mts
 * Variáveis opcionais: SITE_URL (padrão https://www.roseimports.com.br)
 *
 * Não precisa de nenhuma chave. Usa HEAD nos originais do Supabase para
 * gastar o mínimo de egress. Sai com código 1 se encontrar problema.
 */
import { appendFile } from "node:fs/promises";

const SITE = (process.env.SITE_URL ?? "https://www.roseimports.com.br").replace(/\/$/, "");
const PAGES = ["/", "/catalogo"];
const MAX_OPTIMIZED_CHECKS = 12;
const TIMEOUT_MS = 15_000;

type Problem = { kind: string; url: string; detail: string };
const problems: Problem[] = [];

const decodeHtml = (s: string) => s.replace(/&amp;/g, "&");

async function request(url: string, method: "GET" | "HEAD" = "GET") {
  return fetch(url, {
    method,
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "user-agent": "rose-imports-image-monitor" },
  });
}

async function getHtml(path: string): Promise<string | null> {
  const url = SITE + path;
  try {
    const res = await request(url);
    if (!res.ok) {
      problems.push({ kind: "página", url, detail: `HTTP ${res.status}` });
      return null;
    }
    return await res.text();
  } catch (err) {
    problems.push({ kind: "página", url, detail: String(err) });
    return null;
  }
}

async function main() {
  const optimized = new Set<string>();
  const originals = new Set<string>();
  const productPages = new Set<string>();

  for (const path of PAGES) {
    const html = await getHtml(path);
    if (!html) continue;
    const text = decodeHtml(html);

    for (const m of text.matchAll(/\/_next\/image\?url=[^"'\s,)]+/g)) optimized.add(m[0]);
    for (const m of text.matchAll(
      /https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/product-images\/[^"'\s?&),\\]+/g,
    )) originals.add(m[0]);
    for (const m of text.matchAll(/href="(\/produto\/[^"#?]+)"/g)) productPages.add(m[1]);
  }

  // Uma página de produto, onde a foto grande passa pelo otimizador.
  const firstProduct = [...productPages][0];
  if (firstProduct) {
    const html = await getHtml(firstProduct);
    if (html) {
      for (const m of decodeHtml(html).matchAll(/\/_next\/image\?url=[^"'\s,)]+/g)) optimized.add(m[0]);
    }
  }

  // Originais vindos de URLs do otimizador também entram na checagem.
  for (const u of optimized) {
    const src = new URL(u, SITE).searchParams.get("url");
    if (src?.includes("/product-images/")) originals.add(src);
  }

  if (originals.size === 0) {
    problems.push({ kind: "extração", url: SITE, detail: "nenhuma imagem de produto encontrada no HTML" });
  }

  // 1) Otimizador da Vercel: 402 = cota esgotada.
  // Uma largura por imagem de origem, para variar as imagens checadas.
  const oneWidthPerSource = new Map<string, string>();
  for (const path of optimized) {
    const src = new URL(path, SITE).searchParams.get("url") ?? path;
    if (!oneWidthPerSource.has(src)) oneWidthPerSource.set(src, path);
  }
  const toCheck = [...oneWidthPerSource.values()].slice(0, MAX_OPTIMIZED_CHECKS);
  let optimizedOk = 0;
  for (const path of toCheck) {
    const url = SITE + path;
    try {
      const res = await request(url);
      await res.arrayBuffer();
      if (res.ok) optimizedOk++;
      else
        problems.push({
          kind: res.status === 402 ? "vercel-402" : "vercel",
          url,
          detail: `HTTP ${res.status} ${res.headers.get("x-vercel-error") ?? ""}`.trim(),
        });
    } catch (err) {
      problems.push({ kind: "vercel", url, detail: String(err) });
    }
  }

  // 2) Originais no Supabase: precisam responder 200.
  let originalsOk = 0;
  await Promise.all(
    [...originals].map(async (url) => {
      try {
        const res = await request(url, "HEAD");
        if (res.ok) originalsOk++;
        else problems.push({ kind: "supabase", url, detail: `HTTP ${res.status}` });
      } catch (err) {
        problems.push({ kind: "supabase", url, detail: String(err) });
      }
    }),
  );

  const checkedOptimized = toCheck.length;
  const lines = [
    `## Monitor de imagens — ${SITE}`,
    "",
    `- Otimizador da Vercel (/_next/image): ${optimizedOk}/${checkedOptimized} ok`,
    `- Originais no Supabase (product-images): ${originalsOk}/${originals.size} ok`,
    "",
  ];
  if (problems.length) {
    const has402 = problems.some((p) => p.kind === "vercel-402");
    lines.push(`### ❌ ${problems.length} problema(s)`);
    if (has402) {
      lines.push(
        "",
        "> A cota de otimização de imagens da Vercel acabou (402). O site continua mostrando as fotos pelo fallback, mas elas passam a sair do Supabase: acompanhe o egress em Supabase → Usage.",
      );
    }
    lines.push("", "| Tipo | Detalhe | URL |", "| --- | --- | --- |");
    for (const p of problems.slice(0, 50)) lines.push(`| ${p.kind} | ${p.detail} | ${p.url} |`);
  } else {
    lines.push("### ✅ Tudo certo");
  }

  const report = lines.join("\n");
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report + "\n");

  if (problems.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
