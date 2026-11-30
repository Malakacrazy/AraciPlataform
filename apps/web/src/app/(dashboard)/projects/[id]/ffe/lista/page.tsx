import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { Bodoni_Moda, Poppins } from "next/font/google";
import { authOptions } from "@/lib/auth";
import { apiGet, ApiError } from "@/lib/api";
import type { Area, Product, Project, ProductSpecification } from "@/lib/types";
import { PrintButton } from "@/components/products/print-button";

// Onda 1 -- PDF unificado. Substitui o PDF "Sugestão de Acabamentos" que
// o Captura gerava a partir do orçamento guardado só no navegador: agora
// a lista sai da plataforma, com a mesma identidade visual (paleta,
// Bodoni Moda + Poppins, logo), agrupada por AMBIENTE (como a
// especificação é organizada aqui) e com o preço de referência da loja --
// o estúdio não cobra comissão sobre FF&E, então é a lista de compras do
// cliente. A observação interna (notes) nunca aparece aqui.
const title = Bodoni_Moda({ subsets: ["latin"], weight: ["400", "600"] });
const body = Poppins({ subsets: ["latin"], weight: ["300", "400", "500"] });

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function imageOf(p: Product): string | null {
  if (p.imageStoredUrl && p.imageStoredFrom === p.imageUrl) return p.imageStoredUrl;
  return p.imageUrl ?? null;
}

function storeOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function lineTotal(spec: ProductSpecification): number {
  return spec.unitPrice ? spec.quantity * Number(spec.unitPrice) : 0;
}

export default async function ListaDeComprasPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) {
    redirect("/api/auth/signin");
  }

  const { id } = await params;
  let project: Project;
  let areas: Area[];
  try {
    [project, areas] = await Promise.all([
      apiGet<Project>(`projects/${id}`),
      apiGet<Area[]>(`projects/${id}/areas`),
    ]);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const specsByArea = await Promise.all(
    areas.map((area) => apiGet<ProductSpecification[]>(`areas/${area.id}/specifications`)),
  );
  const sections = areas
    .map((area, i) => ({ area, specs: specsByArea[i] }))
    .filter((s) => s.specs.length > 0);

  const allSpecs = sections.flatMap((s) => s.specs);
  const totalUnits = allSpecs.reduce((sum, s) => sum + s.quantity, 0);
  const total = allSpecs.reduce((sum, s) => sum + lineTotal(s), 0);
  const withoutPrice = allSpecs.filter((s) => !s.unitPrice).length;
  const today = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });

  return (
    <main className={`${body.className} lista-compras mx-auto flex max-w-4xl flex-col gap-4 px-6 py-10 print:max-w-none print:p-0`}>
      <style>{`
        .lista-compras { --ferrugem:#A35940; --areia:#E8DED4; --duna:#CDB8A3; --grafite:#454D59; --papel:#F5F0EB; --tinta:#2E2620; --suave:#7A6A60; }
        .lista-compras .doc { background: var(--papel); color: var(--tinta); }
        .lista-compras .acento { height: 6px; background: var(--ferrugem); }
        .lista-compras .regua { border-color: var(--duna); }
        .lista-compras .suave { color: var(--suave); }
        .lista-compras .destaque { background: var(--grafite); color: var(--papel); }
        .lista-compras .ambiente { color: var(--ferrugem); border-color: var(--ferrugem); }
        @page { size: A4; margin: 12mm; }
        @media print {
          .lista-compras .doc { background: white; }
          .lista-compras .linha { break-inside: avoid; }
          .lista-compras section { break-inside: auto; }
        }
      `}</style>

      <div className="flex items-center justify-between print:hidden">
        <Link href={`/projects/${id}/ffe`} className="text-xs text-zinc-500 hover:underline dark:text-zinc-400">
          ← FF&E de {project.name}
        </Link>
        <PrintButton />
      </div>

      <article className="doc overflow-hidden rounded-lg print:rounded-none">
        <div className="acento" />
        <header className="regua flex items-center justify-between border-b px-8 py-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/studio-araci-horizontal.png" alt="Studio Araci" className="h-12 w-auto" />
          <div className="text-right">
            <p className="suave text-[10px] uppercase tracking-[0.2em]">Documento</p>
            <p className={`${title.className} text-xl`}>Lista de compras</p>
            <p className="suave text-xs">{today}</p>
          </div>
        </header>

        <div className="regua flex flex-wrap items-baseline justify-between gap-2 border-b px-8 py-4">
          <div>
            <p className="suave text-[10px] uppercase tracking-[0.2em]">Projeto</p>
            <p className={`${title.className} text-2xl`}>{project.name}</p>
          </div>
          {project.client?.name && <p className="suave text-sm">Cliente: {project.client.name}</p>}
        </div>

        <div className="grid grid-cols-3 gap-3 px-8 py-5">
          <div className="regua rounded border px-4 py-3">
            <p className="suave text-[10px] uppercase tracking-[0.15em]">Produtos</p>
            <p className="text-xl">{allSpecs.length}</p>
          </div>
          <div className="regua rounded border px-4 py-3">
            <p className="suave text-[10px] uppercase tracking-[0.15em]">Unidades</p>
            <p className="text-xl">{totalUnits}</p>
          </div>
          <div className="destaque rounded px-4 py-3">
            <p className="text-[10px] uppercase tracking-[0.15em] opacity-80">Total de referência</p>
            <p className="text-xl">{BRL.format(total)}</p>
          </div>
        </div>

        {sections.length === 0 && (
          <p className="suave px-8 pb-8 text-sm">Nenhum produto especificado neste projeto ainda.</p>
        )}

        {sections.map(({ area, specs }) => {
          const subtotal = specs.reduce((sum, s) => sum + lineTotal(s), 0);
          return (
            <section key={area.id} className="px-8 pb-6">
              <h2 className={`${title.className} ambiente border-b pb-1 text-lg`}>{area.name}</h2>
              <div className="suave grid grid-cols-[56px_1fr_70px_110px_110px] gap-3 py-2 text-[10px] uppercase tracking-[0.12em]">
                <span />
                <span>Produto</span>
                <span className="text-right">Qtd</span>
                <span className="text-right">Preço un.</span>
                <span className="text-right">Subtotal</span>
              </div>
              {specs.map((spec) => {
                const p = spec.product;
                const img = imageOf(p);
                const store = storeOf(p.sourceUrl);
                return (
                  <div
                    key={spec.id}
                    className="linha regua grid grid-cols-[56px_1fr_70px_110px_110px] items-center gap-3 border-t py-2 text-sm"
                  >
                    {img ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={img} alt="" className="h-14 w-14 rounded object-contain" />
                    ) : (
                      <span className="h-14 w-14 rounded bg-white/60" />
                    )}
                    <div>
                      <p>{p.name}</p>
                      <p className="suave text-xs">
                        {[p.supplier, p.sku ? `SKU ${p.sku}` : null, store].filter(Boolean).join(" · ")}
                      </p>
                      {p.sourceUrl && (
                        <a href={p.sourceUrl} className="suave break-all text-[10px] underline print:no-underline">
                          {p.sourceUrl}
                        </a>
                      )}
                    </div>
                    <p className="text-right">
                      {spec.quantity}
                      {p.unit ? ` ${p.unit}` : ""}
                    </p>
                    <p className="text-right">{spec.unitPrice ? BRL.format(Number(spec.unitPrice)) : "—"}</p>
                    <p className="text-right">{spec.unitPrice ? BRL.format(lineTotal(spec)) : "—"}</p>
                  </div>
                );
              })}
              <div className="regua flex justify-end gap-6 border-t pt-2 text-sm">
                <span className="suave">Subtotal {area.name}</span>
                <span>{BRL.format(subtotal)}</span>
              </div>
            </section>
          );
        })}

        {sections.length > 0 && (
          <div className="destaque mx-8 mb-6 flex items-center justify-between rounded px-5 py-3">
            <span className="text-xs uppercase tracking-[0.2em]">Total de referência</span>
            <span className="text-lg">{BRL.format(total)}</span>
          </div>
        )}

        <footer className="regua flex items-end justify-between gap-6 border-t px-8 py-5">
          <p className="suave text-[10px] leading-relaxed">
            Preços de referência das lojas na data da especificação, sujeitos a alteração e disponibilidade.
            {withoutPrice > 0 && ` ${withoutPrice} item(ns) sem preço não entram no total.`}
            <br />
            Studio Araci · Tudo começa pelo que você sente.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/studio-araci-horizontal.png" alt="" className="h-6 w-auto opacity-70" />
        </footer>
        <div className="acento" />
      </article>
    </main>
  );
}
