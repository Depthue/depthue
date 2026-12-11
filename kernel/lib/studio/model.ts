// GENERATED from Depthue Studio (src/lib/studio/model.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
import { z } from "zod";

export const recipeSchema = z.object({
  schema: z.literal(1).default(1),
  resolution: z
    .union([z.literal(128), z.literal(256), z.literal(384)])
    .default(256),
  shape: z.enum(["coin", "plaque"]),
  widthMm: z.number().min(15).max(400),
  heightMm: z.number().min(15).max(400),
  baseMm: z.number().min(0.2).max(20),
  reliefMm: z.number().min(0.1).max(20),
  rimMm: z.number().min(0).max(12),
  rimHeight: z.number().min(0).max(1),
  gamma: z.number().min(0.2).max(3),
  contrast: z.number().min(0.2).max(3),
  smoothing: z.number().int().min(0).max(8),
  invert: z.boolean(),
  background: z.number().min(0).max(0.8),
  subjectScale: z.number().min(0.4).max(1.6),
  offsetX: z.number().min(-0.5).max(0.5),
  offsetY: z.number().min(-0.5).max(0.5),
  // Fades the photo's square border into the background. Recipes saved before
  // this field existed parse as 0, so they rebuild exactly as approved.
  edgeSoftness: z.number().min(0).max(0.25).default(0),
  // Bend of a plaque around its vertical axis in degrees: 0 is flat, 360 is a
  // closed tube (a night light lithophane). Curved reliefs stand upright.
  curveDeg: z.number().min(0).max(360).default(0),
  topText: z.string().max(60),
  bottomText: z.string().max(60),
  textSize: z.number().min(2).max(12),
  textHeight: z.number().min(0).max(1),
  textRadius: z.number().min(0.25).max(0.92),
  material: z.enum(["bronze", "silver", "clay", "resin"]),
});
export type Recipe = z.infer<typeof recipeSchema>;
export const DEFAULT_RECIPE: Recipe = {
  schema: 1,
  resolution: 256,
  shape: "coin",
  widthMm: 50,
  heightMm: 50,
  baseMm: 2,
  reliefMm: 1.4,
  rimMm: 3,
  rimHeight: 0.44,
  gamma: 1,
  contrast: 1.4,
  smoothing: 0,
  invert: false,
  background: 0.22,
  subjectScale: 0.8,
  offsetX: 0,
  offsetY: 0,
  edgeSoftness: 0.06,
  curveDeg: 0,
  topText: "",
  bottomText: "",
  textSize: 4,
  textHeight: 0.85,
  textRadius: 0.78,
  material: "bronze",
};
export const PRESETS = [
  {
    id: "heritage",
    name: "Heritage coin",
    description: "50 mm coin with a raised rim",
    recipe: {
      ...DEFAULT_RECIPE,
      topText: "FOREVER REMEMBERED",
      bottomText: "EST. 2026",
    },
  },
  {
    id: "portrait",
    name: "Portrait plaque",
    description: "100 × 130 mm portrait relief",
    recipe: {
      ...DEFAULT_RECIPE,
      shape: "plaque" as const,
      widthMm: 100,
      heightMm: 130,
      baseMm: 3,
      reliefMm: 4,
      rimMm: 2,
      subjectScale: 0.86,
      textSize: 6,
      material: "clay" as const,
    },
  },
  {
    id: "medallion",
    name: "Pet keepsake",
    description: "65 mm personalised medallion",
    recipe: {
      ...DEFAULT_RECIPE,
      widthMm: 65,
      heightMm: 65,
      topText: "MY BEST FRIEND",
      bottomText: "ALWAYS BY MY SIDE",
      reliefMm: 3,
      material: "silver" as const,
    },
  },
  {
    id: "lithophane",
    name: "Lithophane",
    description: "100 × 75 mm backlit photo plaque",
    /** The photo's own brightness is the depth: dark areas print thick and block light. */
    grayscale: true,
    recipe: {
      ...DEFAULT_RECIPE,
      shape: "plaque" as const,
      widthMm: 100,
      heightMm: 75,
      baseMm: 0.8,
      reliefMm: 2.4,
      rimMm: 2,
      rimHeight: 1,
      gamma: 1,
      contrast: 1,
      smoothing: 1,
      background: 0,
      subjectScale: 1,
      edgeSoftness: 0,
      invert: true,
      material: "resin" as const,
    },
  },
  {
    id: "lithophane-curved",
    name: "Curved lithophane",
    description: "120 × 90 mm backlit plaque bent 120°",
    grayscale: true,
    recipe: {
      ...DEFAULT_RECIPE,
      shape: "plaque" as const,
      widthMm: 120,
      heightMm: 90,
      baseMm: 0.8,
      reliefMm: 2.4,
      rimMm: 2,
      rimHeight: 1,
      gamma: 1,
      contrast: 1,
      smoothing: 1,
      background: 0,
      subjectScale: 1,
      edgeSoftness: 0,
      invert: true,
      curveDeg: 120,
      material: "resin" as const,
    },
  },
  {
    id: "night-light",
    name: "Night light tube",
    description: "Closed lithophane tube, 40 mm across, 90 mm tall",
    grayscale: true,
    recipe: {
      ...DEFAULT_RECIPE,
      shape: "plaque" as const,
      widthMm: 126,
      heightMm: 90,
      baseMm: 0.8,
      reliefMm: 2.4,
      rimMm: 0,
      rimHeight: 0,
      gamma: 1,
      contrast: 1,
      smoothing: 1,
      background: 0,
      subjectScale: 1,
      edgeSoftness: 0,
      invert: true,
      curveDeg: 360,
      material: "resin" as const,
    },
  },
  {
    id: "painting",
    name: "Filament painting",
    description: "120 × 90 mm photo in stacked filament colours",
    /** Brightness picks the layer count; filament swaps at set heights paint the picture. */
    grayscale: true,
    painting: true,
    recipe: {
      ...DEFAULT_RECIPE,
      shape: "plaque" as const,
      widthMm: 120,
      heightMm: 90,
      baseMm: 0.56,
      reliefMm: 1.92,
      rimMm: 0,
      rimHeight: 0,
      gamma: 1,
      contrast: 1,
      smoothing: 0,
      background: 0,
      subjectScale: 1,
      edgeSoftness: 0,
      invert: false,
      material: "resin" as const,
    },
  },
  {
    id: "blank",
    name: "Blank canvas",
    description: "Start with your own dimensions",
    recipe: { ...DEFAULT_RECIPE, rimMm: 0, subjectScale: 1, edgeSoftness: 0 },
  },
];
/** Presets whose depth comes from the photo's brightness instead of a depth model. */
export const isGrayscalePreset = (id: string) => PRESETS.some((p) => p.id === id && "grayscale" in p && p.grayscale);
/** Presets that print as stacked filament colours. */
export const isPaintingPreset = (id: string) => PRESETS.some((p) => p.id === id && "painting" in p && p.painting);
/**
 * Plans. Every account starts on Free (stored as "trial" for compatibility
 * with existing rows): a small monthly credit allowance, enough to try every
 * cloud feature, a few cloud projects and a little private storage, no card.
 * Three paid plans add credits, private storage, projects, templates and
 * priority on the cloud queue, billed monthly or yearly (the yearly price is
 * ten months, so two months are free). Credits are defined in credits.ts:
 * one credit is about one cent of provider cost for cloud work. Credits pay
 * for cloud AI only; what the browser does by itself costs nothing.
 *
 * The credit allowance is monthly on every plan, including yearly billing:
 * `creditPeriod` on the account is always a calendar month key and the
 * server resets `creditsUsed` when the month changes (see server.ts). A
 * subscription that ends falls back to Free: its credits, projects and
 * storage are the Free numbers again, nothing is deleted.
 *
 * Every surface advertises the numbers from here, and checkout verifies the
 * live Whop plan against them, so a price change is one deliberate edit.
 * Paid checkout opens only when NEXT_PUBLIC_STUDIO_PAID_PLANS is true and the
 * Whop plan ids are configured (STUDIO_WHOP_PLANS).
 *
 * Two ladders. The account stores a plan id, never the Whop plan it pays
 * for, so a price change is a new id: `maker`, `studio` and `pro` are the
 * 2026 ladder and keep their numbers for every account that holds one, for
 * as long as it renews. `maker_2`, `seller` and `shop` are the ladder the
 * owner approved on 2026-12-11. Which ladder is sold is decided on the
 * server (`offeredPlans()` in config.ts): the new one once all six of its
 * Whop plans are configured, else the 2026 one. A plan that is not offered
 * is never shown to buy, only to the account that holds it.
 */
export type BillingInterval = "month" | "year";
export const BILLING_INTERVALS = ["month", "year"] as const satisfies readonly BillingInterval[];
export type PlanDefinition = {
  id: string;
  name: string;
  tagline: string;
  /** US dollars a month, billed monthly. */
  monthly: number;
  /** US dollars a year, billed yearly. */
  yearly: number;
  /** Credits each calendar month, on every plan and billing interval. */
  credits: number;
  storage: number;
  projects: number;
  /** Saved relief templates. */
  templates: number;
  /** New customer proof links a calendar month (UTC), or null for no monthly limit. */
  proofsPerMonth: number | null;
  /** Cloud jobs from this plan are claimed before Free jobs. */
  priority: boolean;
  popular?: boolean;
  /** The 2026 ladder: honoured for every account that holds it, sold only while the new ladder is not configured. */
  legacy?: boolean;
};
export const PLANS = {
  trial: {
    id: "trial",
    name: "Free",
    tagline: "Try every fix and check on your own models.",
    monthly: 0,
    yearly: 0,
    credits: 20,
    storage: 250 * 1024 * 1024,
    projects: 5,
    templates: 10,
    proofsPerMonth: 3,
    priority: false,
  },
  maker: {
    id: "maker",
    name: "Maker",
    tagline: "For fixing and printing your own models.",
    monthly: 5,
    yearly: 48,
    credits: 1200,
    storage: 5 * 1024 * 1024 * 1024,
    projects: 300,
    templates: 100,
    proofsPerMonth: null,
    priority: false,
    legacy: true,
  },
  studio: {
    id: "studio",
    name: "Studio",
    tagline: "For makers who print and sell every week.",
    monthly: 12,
    yearly: 120,
    credits: 3000,
    storage: 20 * 1024 * 1024 * 1024,
    projects: 1000,
    templates: 300,
    proofsPerMonth: null,
    priority: true,
    popular: true,
    legacy: true,
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "For print farms and shops with daily orders.",
    monthly: 29,
    yearly: 288,
    credits: 8000,
    storage: 50 * 1024 * 1024 * 1024,
    projects: 5000,
    templates: 1000,
    proofsPerMonth: null,
    priority: true,
    legacy: true,
  },
  // The ladder approved on 2026-12-11 (prod/jobs/2026-12-10-depthue-studio-2/hue/pricing.md). Yearly is ten months on every plan.
  maker_2: {
    id: "maker_2",
    name: "Maker",
    tagline: "For fixing and printing your own models.",
    monthly: 9,
    yearly: 90,
    credits: 500,
    storage: 5 * 1024 * 1024 * 1024,
    projects: 300,
    templates: 100,
    proofsPerMonth: null,
    priority: false,
  },
  seller: {
    id: "seller",
    name: "Seller",
    tagline: "For makers who print and sell every week.",
    monthly: 19,
    yearly: 190,
    credits: 1500,
    storage: 20 * 1024 * 1024 * 1024,
    projects: 1000,
    templates: 300,
    proofsPerMonth: null,
    priority: true,
    popular: true,
  },
  shop: {
    id: "shop",
    name: "Shop",
    tagline: "For print farms and shops with daily orders.",
    monthly: 49,
    yearly: 490,
    credits: 4000,
    storage: 50 * 1024 * 1024 * 1024,
    projects: 5000,
    templates: 1000,
    proofsPerMonth: null,
    priority: true,
  },
} as const satisfies Record<string, PlanDefinition>;
export type Plan = keyof typeof PLANS;
/** The 2026 ladder: kept for the accounts that hold it, sold only until the new ladder is configured. */
export const LEGACY_PLANS = ["maker", "studio", "pro"] as const satisfies readonly Plan[];
/** The ladder approved on 2026-12-11, sold once its six Whop plans exist. */
export const LADDER_PLANS = ["maker_2", "seller", "shop"] as const satisfies readonly Plan[];
/** Every paid plan an account can hold, on either ladder. */
export const PAID_PLANS = [...LEGACY_PLANS, ...LADDER_PLANS] as const satisfies readonly Plan[];
export type PaidPlan = (typeof PAID_PLANS)[number];
/** One of the two ladders: what a surface may offer to buy. */
export type Ladder = typeof LEGACY_PLANS | typeof LADDER_PLANS;
export const isPaidPlan = (plan: string): plan is PaidPlan => (PAID_PLANS as readonly string[]).includes(plan);
export const isLegacyPlan = (plan: string) => (LEGACY_PLANS as readonly string[]).includes(plan);
/** The plan a ladder marks as most popular, for the one primary action. */
export const popularPlan = (offered: Ladder): PaidPlan => offered.find((p) => "popular" in PLANS[p] && PLANS[p].popular) ?? offered[0];
/** "Maker $5": tells the two Makers apart where both can appear (the console). */
export const planLabel = (plan: Plan) => (isPaidPlan(plan) ? `${PLANS[plan].name} $${PLANS[plan].monthly}` : PLANS[plan].name);
/** The yearly toggle's note: "two months free" when every offered plan's year is exactly ten months, else the largest saving. */
export function yearlyNote(offered: Ladder) {
  if (offered.every((p) => PLANS[p].yearly === PLANS[p].monthly * 10)) return "Two months free";
  return `Save up to ${Math.max(...offered.map((p) => yearlySaving(p)))}%`;
}
export const isPlan = (plan: string): plan is Plan => plan in PLANS;
/** A stored plan value as a known plan; unknown or legacy values read as Free. */
export const planOf = (plan: string): Plan => (isPlan(plan) ? plan : "trial");
/** The price of a plan for an interval, in US dollars for the whole period. */
export const planPrice = (plan: Plan, interval: BillingInterval) => (interval === "year" ? PLANS[plan].yearly : PLANS[plan].monthly);
/** Dollars a month when billed yearly, as shown under the yearly toggle. */
export const monthlyEquivalent = (plan: Plan) => Math.round((PLANS[plan].yearly / 12) * 100) / 100;
/** How much a year costs less than twelve months, as a whole percentage. */
export function yearlySaving(plan: Plan) {
  const full = PLANS[plan].monthly * 12;
  return full ? Math.round((1 - PLANS[plan].yearly / full) * 100) : 0;
}
/** Whop bills in days: a month is 30, a year 365. Checkout checks the live plan against this. */
export const billingPeriodDays = (interval: BillingInterval) => (interval === "year" ? 365 : 30);
export const planStorageGb = (plan: Plan) => Math.round(PLANS[plan].storage / 1024 ** 3);
/** "250 MB" or "5 GB": the storage of a plan as people read it. */
export const planStorageLabel = (plan: Plan) => storageLabel(PLANS[plan].storage);
export const storageLabel = (bytes: number) => (bytes >= 1024 ** 3 ? `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
/** The cheapest plan a ladder offers, for "from $9 a month" copy. */
export const cheapestPaidPlan = (offered: Ladder): PaidPlan => [...offered].sort((a, b) => PLANS[a].monthly - PLANS[b].monthly)[0];
/** Paid checkout stays closed until the owner turns it on; the plans are shown either way. */
export const paidPlansEnabled = () => process.env.NEXT_PUBLIC_STUDIO_PAID_PLANS === "true";
export type LocalProject = {
  id: string;
  title: string;
  customer: string;
  notes: string;
  recipe: Recipe;
  depth: Float32Array;
  width: number;
  height: number;
  updatedAt: string;
  source?: Blob;
  cloudId?: string;
  cloudVersion?: number;
  rawDepthAssetId?: string;
  sourceAssetId?: string;
  cloudRequestKey?: string;
  cloudRequestSource?: string;
  dirty?: boolean;
  /** The photo changed after the depth was made: the relief no longer matches it. */
  depthStale?: boolean;
  /** Set on a new project with a photo; the editor starts one cloud job once signed in. */
  autoDepth?: boolean;
};
export const MAX_FILE_BYTES = 12 * 1024 * 1024;
export const FIELD_SIZE = 384;
/**
 * Whop membership statuses that still grant access while the paid period
 * runs: a renewal that failed (past_due) keeps access until the period ends
 * while Whop retries the card, and a scheduled cancellation (canceling) keeps
 * it until the end of the paid period.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "canceling"] as const;
export const subscriptionActive = (account: { subscriptionStatus: string; periodEnd: Date | null }, now = new Date()) =>
  (ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(account.subscriptionStatus) && !!account.periodEnd && account.periodEnd > now;
/** The plan in force: the paid plan while its subscription runs, otherwise Free. */
export function planFor(account: {
  plan: string;
  subscriptionStatus: string;
  periodEnd: Date | null;
}): Plan {
  return isPaidPlan(account.plan) && subscriptionActive(account) ? account.plan : "trial";
}
/** A paid plan whose subscription has ended. The account is a Free account again; this only drives the renew banner. */
export const lapsed = (account: { plan: string; subscriptionStatus: string; periodEnd: Date | null }) =>
  isPaidPlan(account.plan) && planFor(account) === "trial";
/** A renewal payment failed and Whop is retrying it; access continues to the period end. */
export const paymentFailed = (account: { subscriptionStatus: string; periodEnd: Date | null }) =>
  account.subscriptionStatus === "past_due" && !!account.periodEnd && account.periodEnd > new Date();
