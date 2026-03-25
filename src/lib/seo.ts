export const SITE_NAME = "PhantomCode";
export const SITE_ORIGIN = "https://phantom.stellar.buzz";
export const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/og-image.png`;
export const DEFAULT_OG_IMAGE_ALT =
  "PhantomCode preview card showing the game mark and the tagline Infer the hidden code. Prove the result on-chain.";
export const INDEXABLE_ROBOTS = "index,follow,max-image-preview:large";
export const NOINDEX_ROBOTS = "noindex,nofollow,noarchive";

export interface SeoPayload {
  title: string;
  description: string;
  canonicalUrl: string;
  robots: string;
}

function buildUrl(pathname: string) {
  return new URL(pathname || "/", SITE_ORIGIN).toString();
}

export function getSeoForPath(pathname: string): SeoPayload {
  if (pathname.startsWith("/play/")) {
    return {
      title: "Live Game | PhantomCode",
      description:
        "Current PhantomCode game session. Active gameplay routes are not intended for search indexing.",
      canonicalUrl: buildUrl("/"),
      robots: NOINDEX_ROBOTS,
    };
  }

  if (pathname.startsWith("/results/")) {
    return {
      title: "Game Results | PhantomCode",
      description:
        "PhantomCode results and settlement state for a single game. Result routes are not intended for search indexing.",
      canonicalUrl: buildUrl("/"),
      robots: NOINDEX_ROBOTS,
    };
  }

  if (pathname === "/how-to-play") {
    return {
      title: "How To Play PhantomCode | Rules, Feedback, and Payouts",
      description:
        "Learn PhantomCode rules, feedback symbols, tiers, payouts, and how the zk-native deduction loop works on Stellar.",
      canonicalUrl: buildUrl(pathname),
      robots: INDEXABLE_ROBOTS,
    };
  }

  if (pathname === "/leaderboard") {
    return {
      title: "PhantomCode Leaderboard | Top Players and PHANTOM Earnings",
      description:
        "See top PhantomCode players ranked by win rate, average guesses, and PHANTOM earned.",
      canonicalUrl: buildUrl(pathname),
      robots: INDEXABLE_ROBOTS,
    };
  }

  if (pathname === "/profile") {
    return {
      title: "Player Profile | PhantomCode",
      description:
        "Wallet profile and player stats for PhantomCode. Profile routes are not intended for search indexing.",
      canonicalUrl: buildUrl("/"),
      robots: NOINDEX_ROBOTS,
    };
  }

  return {
    title: "PhantomCode | ZK-Native Deduction Game on Stellar",
    description:
      "Play PhantomCode, a zk-native deduction game on Stellar where you infer a hidden 4-digit code, wager PHANTOM, and settle on-chain.",
    canonicalUrl: buildUrl("/"),
    robots: INDEXABLE_ROBOTS,
  };
}
