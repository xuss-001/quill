import { PLANS } from '@/config/stripe'
import { db } from '@/db'
import { getKindeServerSession } from '@kinde-oss/kinde-auth-nextjs/server'
import Stripe from 'stripe'

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? '', {
  apiVersion: '2023-08-16',
  typescript: true,
})

const CACHE_TTL_MS = 5 * 60 * 1000
const GRACE_PERIOD_MS = 86_400_000

export interface SubscriptionPlan {
  name: string
  slug: string
  quota: number
  pagesPerPdf: number
  price: {
    amount: number
    priceIds: { test: string; production: string }
  }
}

export interface UserSubscriptionPlan extends SubscriptionPlan {
  stripeSubscriptionId: string | null
  stripeCurrentPeriodEnd: Date | null
  stripeCustomerId: string | null
  isSubscribed: boolean
  isCanceled: boolean
}

interface CacheEntry {
  data: UserSubscriptionPlan
  timestamp: number
}
const subscriptionCache = new Map<string, CacheEntry>()

interface DbUserSnapshot {
  id: string
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  stripePriceId: string | null
  stripeCurrentPeriodEnd: Date | null
}

interface SyncResult {
  priceId: string | null
  currentPeriodEnd: Date | null
  isCanceled: boolean
  isSubscribed: boolean
  subscriptionId: string | null
  customerId: string | null
}

export function invalidateUserSubscriptionCache(userId: string) {
  subscriptionCache.delete(userId)
}

export function clearAllSubscriptionCache() {
  subscriptionCache.clear()
}

export function checkIsSubscribed(
  stripePriceId: string | null | undefined,
  stripeCurrentPeriodEnd: Date | null | undefined,
  now: number = Date.now()
): boolean {
  return Boolean(
    stripePriceId &&
      stripeCurrentPeriodEnd &&
      stripeCurrentPeriodEnd.getTime() + GRACE_PERIOD_MS > now
  )
}

function buildFallbackProPlan(): SubscriptionPlan {
  return {
    name: 'Pro',
    slug: 'pro',
    quota: 50,
    pagesPerPdf: 25,
    price: {
      amount: 14,
      priceIds: { test: '', production: '' },
    },
  }
}

function resolvePlan(
  isSubscribed: boolean,
  priceId: string | null | undefined
): SubscriptionPlan {
  if (!isSubscribed) return PLANS[0]
  if (!priceId) return buildFallbackProPlan()
  const matched = PLANS.find((p) => p.price.priceIds.test === priceId)
  return matched ?? buildFallbackProPlan()
}

function buildResult(
  snapshot: DbUserSnapshot,
  sync: SyncResult,
  now: number
): UserSubscriptionPlan {
  const plan = resolvePlan(sync.isSubscribed, sync.priceId)
  return {
    ...plan,
    stripeSubscriptionId: sync.subscriptionId,
    stripeCurrentPeriodEnd: sync.currentPeriodEnd,
    stripeCustomerId: sync.customerId,
    isSubscribed: sync.isSubscribed,
    isCanceled: sync.isCanceled,
  }
}

export async function syncUserSubscriptionFromStripe(
  userId: string,
  snapshot: DbUserSnapshot,
  now: number = Date.now()
): Promise<SyncResult> {
  const base: SyncResult = {
    priceId: snapshot.stripePriceId,
    currentPeriodEnd: snapshot.stripeCurrentPeriodEnd,
    isCanceled: false,
    isSubscribed: checkIsSubscribed(
      snapshot.stripePriceId,
      snapshot.stripeCurrentPeriodEnd,
      now
    ),
    subscriptionId: snapshot.stripeSubscriptionId,
    customerId: snapshot.stripeCustomerId,
  }

  if (!snapshot.stripeSubscriptionId) {
    return base
  }

  try {
    const stripePlan = await stripe.subscriptions.retrieve(
      snapshot.stripeSubscriptionId
    )

    const freshPriceId = stripePlan.items.data[0]?.price.id
    const freshPeriodEnd = new Date(stripePlan.current_period_end * 1000)
    const isCanceled = stripePlan.cancel_at_period_end
    const status = stripePlan.status
    const isStripeActive = status === 'active' || status === 'trialing'
    const isGracePeriodValid = checkIsSubscribed(
      freshPriceId,
      freshPeriodEnd,
      now
    )
    const isSubscribed = isStripeActive && isGracePeriodValid

    const priceChanged = freshPriceId !== snapshot.stripePriceId
    const periodChanged =
      freshPeriodEnd.getTime() !==
      snapshot.stripeCurrentPeriodEnd?.getTime()

    if (priceChanged || periodChanged) {
      await db.user.update({
        where: { id: userId },
        data: {
          stripePriceId: freshPriceId,
          stripeCurrentPeriodEnd: freshPeriodEnd,
        },
      })
    }

    return {
      priceId: freshPriceId,
      currentPeriodEnd: freshPeriodEnd,
      isCanceled,
      isSubscribed,
      subscriptionId: snapshot.stripeSubscriptionId,
      customerId: snapshot.stripeCustomerId,
    }
  } catch (e) {
    if (e instanceof Error) {
      const msg = e.message.toLowerCase()
      if (msg.includes('no such subscription') || msg.includes('deleted')) {
        await db.user.update({
          where: { id: userId },
          data: {
            stripeSubscriptionId: null,
            stripePriceId: null,
            stripeCurrentPeriodEnd: null,
          },
        })
        return {
          priceId: null,
          currentPeriodEnd: null,
          isCanceled: false,
          isSubscribed: false,
          subscriptionId: null,
          customerId: snapshot.stripeCustomerId,
        }
      }
    }
    return base
  }
}

export async function getUserSubscriptionPlan(options?: {
  sync?: boolean
}): Promise<UserSubscriptionPlan> {
  const { getUser } = getKindeServerSession()
  const user = getUser()

  if (!user.id) {
    return {
      ...PLANS[0],
      stripeSubscriptionId: null,
      stripeCurrentPeriodEnd: null,
      stripeCustomerId: null,
      isSubscribed: false,
      isCanceled: false,
    }
  }

  const now = Date.now()
  const shouldSync = options?.sync ?? false

  const cached = subscriptionCache.get(user.id)
  if (!shouldSync && cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.data
  }

  const dbUser = await db.user.findFirst({
    where: { id: user.id },
  })

  if (!dbUser) {
    const result: UserSubscriptionPlan = {
      ...PLANS[0],
      stripeSubscriptionId: null,
      stripeCurrentPeriodEnd: null,
      stripeCustomerId: null,
      isSubscribed: false,
      isCanceled: false,
    }
    subscriptionCache.set(user.id, { data: result, timestamp: now })
    return result
  }

  const snapshot: DbUserSnapshot = {
    id: dbUser.id,
    stripeCustomerId: dbUser.stripeCustomerId,
    stripeSubscriptionId: dbUser.stripeSubscriptionId,
    stripePriceId: dbUser.stripePriceId,
    stripeCurrentPeriodEnd: dbUser.stripeCurrentPeriodEnd,
  }

  const syncResult = shouldSync
    ? await syncUserSubscriptionFromStripe(user.id, snapshot, now)
    : {
        priceId: snapshot.stripePriceId,
        currentPeriodEnd: snapshot.stripeCurrentPeriodEnd,
        isCanceled: false,
        isSubscribed: checkIsSubscribed(
          snapshot.stripePriceId,
          snapshot.stripeCurrentPeriodEnd,
          now
        ),
        subscriptionId: snapshot.stripeSubscriptionId,
        customerId: snapshot.stripeCustomerId,
      }

  const result = buildResult(snapshot, syncResult, now)

  subscriptionCache.set(user.id, { data: result, timestamp: now })
  return result
}
