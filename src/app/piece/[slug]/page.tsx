import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Suspense } from "react";
import { pieces, getArtist, getCollection, getPiecesByCollection } from "@/lib/data";
import { getPieceEditorial } from "@/lib/editorial";
import { getArtworkImage, getArtworkAspect, resolveTokenId } from "@/lib/images";
import { getDetailVariants, getArtworkBlur, getProvenance, getOgImage } from "@/lib/provenance";
import { getMotion } from "@/lib/motion";
import { SITE_URL as SITE, ldJson, DEFAULT_OG_IMAGE } from "@/lib/site";
import { getEditionType, getArtistSiteUrl, getPieceTraits, getPieceDescription, getCollectionDisplayName, getArtistDisplayName, sortPieces, SYNTHETIC_TRAITS, PIECE_SYNTHETIC_TRAITS } from "@/lib/curation";
import type { TraitValue } from "@/lib/curation";
import { resolveNav, NO_PARAMS, type PieceNavData } from "@/lib/piece-nav";
import PlaceholderArt from "@/components/PlaceholderArt";
import PieceNav from "@/components/PieceNav";
import PieceNavView from "@/components/PieceNavView";
import PieceLayout from "@/components/PieceLayout";
import OnChainDetails from "@/components/OnChainDetails";
import Features from "@/components/Features";

const PUNK_CANONICAL = "0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb";
const PUNK_V1 = "0xb7f7f6c52f2e2fdb1963eab30438024864c313f6";

/**
 * Derive a human-readable storage label from where the artwork actually lives.
 * Used as the "Storage" row in OnChainDetails - high-signal for fund collectors
 * who care about long-term permanence.
 */
function deriveStorage(originalUri?: string, contractAddress?: string): string | undefined {
  const contract = contractAddress?.toLowerCase();
  // Punks render from on-chain pixel data; the SVG is composed client-side.
  if (contract === PUNK_CANONICAL || contract === PUNK_V1) return "On-chain";
  if (!originalUri) return undefined;
  if (originalUri.startsWith("data:")) return "On-chain";
  if (originalUri.startsWith("ipfs://")) return "IPFS";
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z0-9]+|bafk[a-z0-9]+)$/.test(originalUri)) return "IPFS";
  if (originalUri.startsWith("ar://") || originalUri.includes("arweave.net")) return "Arweave";
  if (originalUri.includes("media-proxy.artblocks.io")) return "IPFS (Art Blocks proxy)";
  // IPFS served over an HTTP gateway (ipfs.pixura.io/ipfs/…, …ipfs.io/…) must be
  // detected before the generic https → Centralized fallback. (plan A.5)
  if (originalUri.includes("/ipfs/") || /^https?:\/\/[^/]*\bipfs\./.test(originalUri)) return "IPFS";
  if (originalUri.startsWith("https://") || originalUri.startsWith("http://")) return "Centralized";
  return undefined;
}

// The catalogue is fully enumerated from data.ts at build time and there is no
// runtime backend, so a slug outside generateStaticParams can never be valid.
// Without this, Next renders unknown slugs on demand and the resulting
// notFound() is served with HTTP **200** — a soft 404 that tells crawlers a
// broken link is a real page. `false` makes them a genuine 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return pieces.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const piece = pieces.find((p) => p.slug === slug);
  if (!piece) return {};
  const artist = getArtist(piece.artistSlug);
  const collection = getCollection(piece.collectionSlug);
  const artistName = artist ? getArtistDisplayName(artist.slug, artist.name) : undefined;
  const title = artistName ? `${piece.title}, ${artistName}` : piece.title;
  const collName = collection ? getCollectionDisplayName(collection.slug, collection.name) : undefined;
  const description = (
    getPieceDescription(piece.slug) ||
    piece.description ||
    (collName ? `${piece.title}, from ${collName}. Held by the Hivemind Digital Culture Fund.` : "Held by the Hivemind Digital Culture Fund.")
  ).slice(0, 200);
  // Falls back to the wordmark card rather than emitting no image: getOgImage
  // returns undefined for SVG sources (the gateway can't transform them), which
  // is every CryptoPunk, so those 43 pieces were unfurling bare.
  const og = getOgImage(piece.slug) ?? DEFAULT_OG_IMAGE;
  return {
    title,
    description,
    openGraph: { title, description, type: "article", images: [{ url: og, width: 1200, alt: piece.title }] },
    twitter: { card: "summary_large_image", title, description, images: [og] },
  };
}

export default async function PiecePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const piece = pieces.find((p) => p.slug === slug);
  if (!piece) notFound();

  const artist = getArtist(piece.artistSlug);
  const collection = getCollection(piece.collectionSlug);
  const realImage = getArtworkImage(piece.slug, piece.contractAddress, piece.tokenId, "detail");

  // Back + Prev/Next chrome is the ONLY thing on this page that ever depended on
  // the query string (the trait filter, the ?from= origin breadcrumb, and the
  // query carried onto sibling links). Reading searchParams here opted all 318
  // piece pages out of static generation — they were served
  // `Cache-Control: private, no-store`, i.e. a function invocation on every
  // visit, crawl and OG unfurl, on exactly the URLs people share. So the nav is
  // now resolved from the URL on the client (src/lib/piece-nav.ts) and everything
  // it needs that is query-independent is assembled statically here.
  const collectionSiblings = getPiecesByCollection(piece.collectionSlug);
  const navData: PieceNavData = {
    pieceSlug: piece.slug,
    collectionSlug: collection?.slug ?? null,
    collectionName: collection ? getCollectionDisplayName(collection.slug, collection.name) : null,
    artistSlug: artist?.slug ?? null,
    artistName: artist ? getArtistDisplayName(artist.slug, artist.name) : null,
    collectionPieceCount: collectionSiblings.length,
    // Curated display order — the same sortPieces order the collection page
    // renders in, so an unfiltered Prev/Next matches the order the reader saw
    // the works in. A filtered walk re-sorts this subset by tokenId client-side.
    siblings: sortPieces(piece.collectionSlug, [...collectionSiblings]).map((p) => ({
      slug: p.slug,
      title: p.title,
      tokenId: p.tokenId ?? null,
      traits: getPieceTraits(p.slug) ?? [],
    })),
  };
  const isPunk = piece.collectionSlug === "cryptopunks";

  // Marketplace links. Punks get both CryptoPunks.app (canonical) and
  // Raster - the canonical V2 contract is indexed there regardless of
  // wrap state. Everything else gets Raster only. Some contracts/tokens
  // aren't in Raster's token index but exist on Raster's slug-based
  // /artwork/ pages, so we override those explicitly.
  const RASTER_CONTRACT_OVERRIDES: Record<string, string> = {
    // Operator, Repeat as necessary - all 4 pieces share the series artwork page.
    "0x99a9b7c1116f9ceeb1652de04d5969cce509b069":
      "https://www.raster.art/artwork/repeat-as-necessary-by-operator",
    // XCOPY, Cope Salada (single-piece contract).
    "0xab3a867a6b14cc2f3286b9f03698656f8a892e9e":
      "https://www.raster.art/artwork/cope-salada-by-xcopy",
  };
  const RASTER_PIECE_OVERRIDES: Record<string, string> = {
    // XCOPY, "Some Other Asshole" - early SuperRare token, not in Raster's token index.
    "0xb932a70a57673d89f4acffbe830e8ed7f75fb9e0:2123":
      "https://www.raster.art/artwork/some-other-asshole-by-xcopy",
  };
  function rasterUrlFor(contract: string, slug: string, tokenId: string): string {
    const c = contract.toLowerCase();
    return (
      RASTER_PIECE_OVERRIDES[`${c}:${tokenId}`] ||
      RASTER_CONTRACT_OVERRIDES[c] ||
      `https://www.raster.art/token/ethereum/${contract}/${resolveTokenId(slug, contract, tokenId)}`
    );
  }
  // Punks: Raster indexes the canonical V2 contract regardless of which
  // contract our copy lives on (V2 canonical or V1 wrapped). Always use
  // V2 for the Raster URL.
  const PUNK_V2 = "0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb";
  const cryptopunksUrl = isPunk && piece.tokenId
    ? `https://cryptopunks.app/cryptopunks/details/${piece.tokenId}`
    : undefined;
  const rasterUrl = piece.contractAddress && piece.tokenId
    ? (isPunk
        ? `https://www.raster.art/token/ethereum/${PUNK_V2}/${piece.tokenId}`
        : rasterUrlFor(piece.contractAddress, piece.slug, piece.tokenId))
    : undefined;

  const artistSiteUrl =
    piece.artistSiteUrl ||
    getArtistSiteUrl(piece.collectionSlug, piece.tokenId, piece.title) ||
    undefined;

  const rawTraits = getPieceTraits(piece.slug);
  // Editorial / curator-added "synthetic" traits sit either side of the
  // on-chain attributes depending on layer:
  //  - Collection-level (SYNTHETIC_TRAITS) prepends — every piece in the
  //    collection carries the credit (QQL "Minted by: Tyler Hobbs" leads
  //    the panel above the algorithmic features).
  //  - Piece-level (PIECE_SYNTHETIC_TRAITS) appends — the fact is unique
  //    to this piece (Punk 269 "Paper Punk: Yes" for the physical
  //    companion) and reads as a footnote below the on-chain traits.
  const collectionSynthetic = SYNTHETIC_TRAITS[piece.collectionSlug];
  const pieceSynthetic = PIECE_SYNTHETIC_TRAITS[piece.slug];
  const merged: Array<[string, TraitValue]> = [
    ...(collectionSynthetic ? (Object.entries(collectionSynthetic) as Array<[string, TraitValue]>) : []),
    ...(rawTraits || []),
    ...(pieceSynthetic ? (Object.entries(pieceSynthetic) as Array<[string, TraitValue]>) : []),
  ];
  const traits: Array<[string, TraitValue]> | null = merged.length ? merged : null;
  // Collections where traits carry curatorial weight (palette, scale, mood,
  // origin) - open the Features panel by default. Others stay collapsed.
  // Traits / Attributes panel opens by default - the on-chain attributes
  // are the readable signature of the work; collapsing them hides the
  // information the reader came for.
  const featuresDefaultOpen = true;
  // Edition format "1/1/N" means a multi-piece series (CryptoPunks 1/1/10000,
  // Fidenza 1/1/999, etc.) - those are the only collections where trait
  // values are filterable, because there ARE other pieces sharing the trait
  // to pivot to. Single-edition 1/1 pieces (Cope Salada, Some Other Asshole,
  // her-favorite-flowers) have nothing to filter against, so traits render
  // as plain catalogue metadata without link affordance.
  const collectionEditionType = getEditionType(piece.collectionSlug);
  const isMultiPieceSeries = /^1\/1\/\d/.test(collectionEditionType);
  // Preservation provenance (C.2): real CID + sha256 from the Filebase pin.
  const provenance = getProvenance(piece.slug);
  // Animated/video pieces (E.1): play the pinned video with the sharp still as poster.
  const animatedVideo =
    provenance?.animation?.cid && provenance.animation.type === "video" && provenance.animation.gateway
      ? { src: provenance.animation.gateway, poster: getDetailVariants(piece.slug)?.src, original: provenance.animation.source }
      : undefined;
  // Generative/interactive HTML pieces (E.1). Run the **pinned gateway copy**
  // (the same URL the gallery tiles use via getMotion), NOT the raw on-chain
  // `data:` URI: the artwork spawns a Web Worker from a blob URL, which browsers
  // block inside a `data:`/opaque-origin document — so the data-URI iframe paints
  // a black square, while the https gateway origin runs it correctly.
  //
  // Per-piece frame accommodations, opt-in by slug. The default stays the
  // strictest thing that works, so a new interactive piece inherits full
  // isolation and an untouched backdrop until someone deliberately relaxes it.
  //
  // backdrop: some works draw themselves transparent when framed, assuming the
  //   host supplies the surface. Operator's Performance Operating System sets
  //   `html.embedded body { background: 0 0 }` so a marketplace shows through.
  //   On this gallery's eggshell that turns white line-work invisible. The
  //   Asendorf works paint every pixel, so a backdrop behind them would be both
  //   invisible and a lie about their edges - hence opt-in, not a default.
  //
  // allowSameOrigin: Chrome cannot load an HTMLMediaElement inside an
  //   opaque-origin document, and `sandbox="allow-scripts"` alone makes the
  //   frame opaque. Operator's score is a `new Audio()`, so without this the
  //   work fetches its .m4a and then stays silent - verified as a controlled
  //   A/B (allow-scripts: NotSupportedError; + allow-same-origin: plays),
  //   with and without CORS headers to rule CORS out.
  //
  //   This is safe HERE and is not a general licence. The pinned copy is served
  //   from lightyear.myfilebase.com, which is cross-origin to this site, so the
  //   frame gets back its own gateway origin, never ours: it still cannot reach
  //   this page's DOM, cookies or storage. The notorious `allow-scripts
  //   allow-same-origin` pairing is only an escape hatch when the framed
  //   document shares the embedder's origin, which this one does not. What it
  //   does concede is storage on the gateway origin, shared with our other
  //   pins - public content, no credentials. Do not switch this on for a piece
  //   served from our own domain.
  //
  // unmountOnStop: destroy the frame on Off / pointer-leave so its sound stops
  //   too. Every other piece keeps its frame mounted and resumes on hover.
  const INTERACTIVE_FRAME: Record<
    string,
    { backdrop?: string; allowSameOrigin?: boolean; unmountOnStop?: boolean }
  > = {
    "performance-operating-system-1": {
      backdrop: "#000000",
      allowSameOrigin: true,
      unmountOnStop: true,
    },
  };
  const interactiveMotion = getMotion(piece.slug);
  const interactive =
    interactiveMotion?.type === "interactive"
      ? { src: interactiveMotion.src, ...INTERACTIVE_FRAME[piece.slug] }
      : undefined;
  // Animated GIF 1/1s (XCOPY): the motion *is* the work, so the piece page
  // auto-animates the GIF by default (still as placeholder; reduced-motion /
  // Reels-off restores the still). Distinct from the <video> transcodes above,
  // which stay opt-in.
  const animatedGif =
    interactiveMotion?.type === "gif" ? { src: interactiveMotion.src } : undefined;
  const STORAGE_LABEL: Record<string, string> = {
    ipfs: "IPFS", arweave: "Arweave", onchain: "On-chain", centralized: "Centralized",
  };
  const storageLabel =
    (provenance?.storage && STORAGE_LABEL[provenance.storage]) ||
    deriveStorage(piece.originalUri, piece.contractAddress);
  // The piece page's right-column stack is composed by PieceLayout from
  // three separate slots so the order matches the editorial brief:
  //   metadata          -> Traits, Exhibitions (subject-of-the-work data)
  //   blockchainDetails -> the on-chain expander (data about the token)
  //   preservedBlock    -> the Hivemind preservation note (data about
  //                        our custody), rendered after the external
  //                        links so it sits with Share as a coda.
  const metadata = (
    <Features
      traits={traits}
      collectionSlug={isMultiPieceSeries ? piece.collectionSlug : undefined}
      defaultOpen={featuresDefaultOpen}
      label={isPunk ? "Attributes" : "Traits"}
    />
  );
  const exhibitionsBlock = piece.exhibitions && piece.exhibitions.length > 0 ? (
    <div>
      <h2 className="text-[10px] tracking-[0.1em] uppercase text-muted font-medium mb-3">
        Exhibitions
      </h2>
      <ul className="space-y-1 text-[13px] leading-snug">
        {piece.exhibitions.map((ex, i) => (
          <li key={i}>
            <span className="text-muted tabular-nums">{ex.date}.</span>{" "}
            {ex.url ? (
              <a
                href={ex.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground-secondary hover:text-foreground transition-colors duration-200 underline decoration-border hover:decoration-foreground underline-offset-4"
              >
                <span className="font-serif italic">{ex.title}</span>
                {ex.location && `, ${ex.location}`}
              </a>
            ) : (
              <>
                <span className="font-serif italic text-foreground-secondary">{ex.title}</span>
                {ex.location && (
                  <span className="text-foreground-secondary">, {ex.location}</span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
  const blockchainDetails = (
    <OnChainDetails
      contractAddress={piece.contractAddress}
      tokenId={piece.tokenId}
      editionType={collectionEditionType}
      storage={storageLabel}
      mintDate={piece.mintDate}
      mintPlatform={piece.mintPlatform}
      provenance={
        provenance?.cid
          ? { cid: provenance.cid, sha256: provenance.sha256, pinnedAt: provenance.pinnedAt, verifiedAt: provenance.verifiedAt }
          : undefined
      }
    />
  );
  // Guard: for video pieces, the artwork the reader is looking at IS the
  // motion piece — a still poster being pinned to IPFS doesn't preserve
  // the work, only its opening frame. When the animation isn't pinned yet
  // (winds-of-yawanawa-213 as of this branch), suppress the Preserved
  // claim so the reader isn't told the artwork is preserved when the
  // video pin is still pending. The block auto-restores the moment
  // animation.pinned flips true after a pin-videos run.
  const videoPinPending =
    provenance?.animation?.type === "video" && !provenance.animation.pinned;
  const preservedBlock = provenance?.cid && !videoPinPending ? (
    <div>
      <h2 className="text-[10px] tracking-[0.1em] uppercase text-muted font-medium mb-2">
        Preserved by Hivemind
      </h2>
      <p className="text-[13px] text-foreground-secondary">
        Pinned to IPFS{provenance.verifiedAt ? ", integrity verified" : ""}
      </p>
    </div>
  ) : null;

  const artistDisplay = artist ? getArtistDisplayName(artist.slug, artist.name) : undefined;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "VisualArtwork",
    name: piece.title,
    url: `${SITE}/piece/${piece.slug}`,
    artform: "Digital art",
    ...(getOgImage(piece.slug) ? { image: getOgImage(piece.slug) } : {}),
    ...(artistDisplay
      ? { creator: { "@type": "Person", name: artistDisplay, ...(artist ? { url: `${SITE}/artist/${artist.slug}` } : {}) } }
      : {}),
    ...(getPieceDescription(piece.slug) || piece.description
      ? { description: getPieceDescription(piece.slug) || piece.description }
      : {}),
    ...(collection ? { isPartOf: { "@type": "Collection", name: getCollectionDisplayName(collection.slug, collection.name) } } : {}),
  };

  return (
    <div className="max-w-[1600px] mx-auto px-6 sm:px-8 lg:px-12 min-h-screen">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(jsonLd) }} />
      {/* Back + Prev/Next. The <Suspense> fallback renders the query-independent
          nav (curated Prev/Next, up-the-hierarchy Back) which IS the correct answer
          for a bare /piece/{slug} URL, so the static HTML is meaningful. PieceNav
          then re-resolves it from the URL on the client when a trait filter or
          ?from= origin is present. Suspense is mandatory here: a prerendered page
          calling useSearchParams fails the production build without it. */}
      <Suspense fallback={<PieceNavView {...resolveNav(navData, NO_PARAMS)} />}>
        <PieceNav {...navData} />
      </Suspense>
      <div className="pt-6 pb-24">
        <PieceLayout
          image={realImage}
          detailSrc={getDetailVariants(piece.slug)?.src}
          detailSrcSet={getDetailVariants(piece.slug)?.srcSet}
          lqip={getArtworkBlur(piece.slug)}
          video={animatedVideo}
          interactive={interactive}
          animatedGif={animatedGif}
          aspect={getArtworkAspect(piece.slug, piece.contractAddress, piece.tokenId)}
          title={piece.title}
          isPunk={isPunk}
          artistName={artist?.name}
          artistSlug={artist?.slug}
          collectionName={collection ? getCollectionDisplayName(collection.slug, collection.name) : undefined}
          collectionSlug={collection?.slug}
          holdingNote={collection?.holdingNote}
          description={getPieceDescription(piece.slug) || piece.description || null}
          collectionDescription={collection?.description || null}
          isOnChain={Boolean(piece.contractAddress && piece.tokenId)}
          physical={piece.physical}
          companion={(() => {
            if (!piece.companionSlug) return undefined;
            const c = pieces.find((p) => p.slug === piece.companionSlug);
            if (!c) return undefined;
            return { slug: c.slug, title: c.title };
          })()}
          metadata={metadata}
          blockchainDetails={blockchainDetails}
          exhibitionsBlock={exhibitionsBlock}
          preservedBlock={preservedBlock}
          rasterUrl={rasterUrl}
          cryptopunksUrl={cryptopunksUrl}
          artistSiteUrl={artistSiteUrl}
          originalUri={piece.originalUri}
          editorialLinks={getPieceEditorial(piece.slug)?.links}
          // Piece-level context only. Collection-level announcements
          // (Hivemind acquisition posts, etc.) live on the collection
          // page and don't repeat across every piece in the set — the
          // focus of a piece page is the piece itself.
          contextLinks={getPieceEditorial(piece.slug)?.context}
          year={piece.year}
          placeholder={<PlaceholderArt collectionSlug={piece.collectionSlug} pieceSlug={piece.slug} className="w-full h-full" />}
        />
      </div>

    </div>
  );
}
