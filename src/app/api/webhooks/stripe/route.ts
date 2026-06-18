import { db } from '@/db'
import {
  invalidateUserSubscriptionCache,
  stripe,
} from '@/lib/stripe'
import { headers } from 'next/headers'
import type Stripe from 'stripe'

async function updateUserSubscriptionFromStripe(
  subscription: Stripe.Subscription
) {
  const updated = await db.user.update({
    where: {
      stripeSubscriptionId: subscription.id,
    },
    data: {
      stripePriceId: subscription.items.data[0]?.price.id,
      stripeCurrentPeriodEnd: new Date(
        subscription.current_period_end * 1000
      ),
      stripeCustomerId: subscription.customer as string,
    },
  })
  invalidateUserSubscriptionCache(updated.id)
  return updated
}

async function clearUserSubscription(
  subscriptionId: string
) {
  const updated = await db.user.update({
    where: {
      stripeSubscriptionId: subscriptionId,
    },
    data: {
      stripeSubscriptionId: null,
      stripePriceId: null,
      stripeCurrentPeriodEnd: null,
    },
  })
  invalidateUserSubscriptionCache(updated.id)
  return updated
}

export async function POST(request: Request) {
  const body = await request.text()
  const signature = headers().get('Stripe-Signature') ?? ''

  let event: Stripe.Event

  try {
    event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET || ''
    )
  } catch (err) {
    return new Response(
      `Webhook Error: ${
        err instanceof Error ? err.message : 'Unknown Error'
      }`,
      { status: 400 }
    )
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session

    if (!session?.metadata?.userId) {
      return new Response(null, { status: 200 })
    }

    const subscription = await stripe.subscriptions.retrieve(
      session.subscription as string
    )

    const userId = session.metadata.userId

    await db.user.update({
      where: {
        id: userId,
      },
      data: {
        stripeSubscriptionId: subscription.id,
        stripeCustomerId: subscription.customer as string,
        stripePriceId: subscription.items.data[0]?.price.id,
        stripeCurrentPeriodEnd: new Date(
          subscription.current_period_end * 1000
        ),
      },
    })

    invalidateUserSubscriptionCache(userId)
  }

  if (event.type === 'invoice.payment_succeeded') {
    const invoice = event.data.object as Stripe.Invoice

    if (invoice.subscription) {
      const subscription = await stripe.subscriptions.retrieve(
        invoice.subscription as string
      )
      try {
        await updateUserSubscriptionFromStripe(subscription)
      } catch (e) {
        console.error(
          `[stripe-webhook] Failed to handle ${event.type}:`,
          e instanceof Error ? e.message : e
        )
      }
    }
  }

  if (event.type === 'customer.subscription.updated') {
    const subscription = event.data
      .object as Stripe.Subscription
    try {
      await updateUserSubscriptionFromStripe(subscription)
    } catch (e) {
      console.error(
        `[stripe-webhook] Failed to handle ${event.type}:`,
        e instanceof Error ? e.message : e
      )
    }
  }

  if (event.type === 'customer.subscription.deleted') {
    const subscription = event.data
      .object as Stripe.Subscription
    try {
      await clearUserSubscription(subscription.id)
    } catch (e) {
      console.error(
        `[stripe-webhook] Failed to handle ${event.type}:`,
        e instanceof Error ? e.message : e
      )
    }
  }

  return new Response(null, { status: 200 })
}
