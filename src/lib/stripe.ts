import { PLANS } from '@/config/stripe'
import { db } from '@/db'
import { getKindeServerSession } from '@kinde-oss/kinde-auth-nextjs/server'
import Stripe from 'stripe'

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? '', {
  apiVersion: '2023-08-16',
  typescript: true,
})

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

  const dbUser = await db.user.findFirst({
    where: {
      id: user.id,
    },
  })

  if (!dbUser) {
    return {
      ...PLANS[0],
      isSubscribed: false,
      isCanceled: false,
      stripeCurrentPeriodEnd: null,
    }
  }

  let isSubscribed = Boolean(
    dbUser.stripePriceId &&
      dbUser.stripeCurrentPeriodEnd && // 86400000 = 1 day
      dbUser.stripeCurrentPeriodEnd.getTime() + 86_400_000 > Date.now()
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
      const isGracePeriodValid =
        freshPeriodEnd.getTime() + 86_400_000 > Date.now()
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

  const plan = isSubscribed
    ? PLANS.find(
        (plan) => plan.price.priceIds.test === latestStripePriceId
      )
    : null

  return {
    ...plan,
    stripeSubscriptionId: dbUser.stripeSubscriptionId,
    stripeCurrentPeriodEnd: latestStripeCurrentPeriodEnd,
    stripeCustomerId: dbUser.stripeCustomerId,
    isSubscribed,
    isCanceled,
  }
}