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
type SubscriptionPlanResult = Awaited<
  ReturnType<typeof getUserSubscriptionPlan>
>
interface CacheEntry {
  data: SubscriptionPlanResult
  timestamp: number
}
const subscriptionCache = new Map<string, CacheEntry>()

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

function buildFallbackProPlan() {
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
) {
  if (!isSubscribed) return PLANS[0]
  if (!priceId) return buildFallbackProPlan()
  const matched = PLANS.find((p) => p.price.priceIds.test === priceId)
  return matched ?? buildFallbackProPlan()
}

export async function getUserSubscriptionPlan() {
  const { getUser } = getKindeServerSession()
  const user = getUser()

  if (!user.id) {
    return {
      ...PLANS[0],
      isSubscribed: false,
      isCanceled: false,
      stripeCurrentPeriodEnd: null,
    }
  }

  const cached = subscriptionCache.get(user.id)
  const now = Date.now()
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.data
  }

  const dbUser = await db.user.findFirst({
    where: {
      id: user.id,
    },
  })

  if (!dbUser) {
    const result = {
      ...PLANS[0],
      isSubscribed: false,
      isCanceled: false,
      stripeCurrentPeriodEnd: null,
    }
    subscriptionCache.set(user.id, { data: result, timestamp: now })
    return result
  }

  let isSubscribed = checkIsSubscribed(
    dbUser.stripePriceId,
    dbUser.stripeCurrentPeriodEnd,
    now
  )

  let isCanceled = false
  let latestStripePriceId = dbUser.stripePriceId
  let latestStripeCurrentPeriodEnd = dbUser.stripeCurrentPeriodEnd

  if (dbUser.stripeSubscriptionId) {
    try {
      const stripePlan = await stripe.subscriptions.retrieve(
        dbUser.stripeSubscriptionId
      )

      const freshPriceId = stripePlan.items.data[0]?.price.id
      const freshPeriodEnd = new Date(
        stripePlan.current_period_end * 1000
      )
      isCanceled = stripePlan.cancel_at_period_end

      const status = stripePlan.status
      const isStripeActive = status === 'active' || status === 'trialing'
      const isGracePeriodValid = checkIsSubscribed(
        freshPriceId,
        freshPeriodEnd,
        now
      )
      isSubscribed = isStripeActive && isGracePeriodValid

      if (
        freshPriceId !== dbUser.stripePriceId ||
        freshPeriodEnd.getTime() !==
          dbUser.stripeCurrentPeriodEnd?.getTime()
      ) {
        await db.user.update({
          where: { id: user.id },
          data: {
            stripePriceId: freshPriceId,
            stripeCurrentPeriodEnd: freshPeriodEnd,
          },
        })
      }

      latestStripePriceId = freshPriceId
      latestStripeCurrentPeriodEnd = freshPeriodEnd
    } catch (e) {
      if (e instanceof Error) {
        const msg = e.message.toLowerCase()
        if (
          msg.includes('no such subscription') ||
          msg.includes('deleted')
        ) {
          await db.user.update({
            where: { id: user.id },
            data: {
              stripeSubscriptionId: null,
              stripePriceId: null,
              stripeCurrentPeriodEnd: null,
            },
          })
          isSubscribed = false
          latestStripePriceId = null
          latestStripeCurrentPeriodEnd = null
        }
      }
    }
  }

  const plan = resolvePlan(isSubscribed, latestStripePriceId)

  const result = {
    ...plan,
    stripeSubscriptionId: dbUser.stripeSubscriptionId,
    stripeCurrentPeriodEnd: latestStripeCurrentPeriodEnd,
    stripeCustomerId: dbUser.stripeCustomerId,
    isSubscribed,
    isCanceled,
  }

  subscriptionCache.set(user.id, { data: result, timestamp: now })
  return result
}