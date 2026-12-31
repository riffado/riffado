import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/auth-server";
import { env } from "@/lib/env";
import { AppError, apiHandler, ErrorCode } from "@/lib/errors";
import { syncPaidSubscription } from "@/lib/hosted/billing/checkout";
import { isStripeConfigured } from "@/lib/hosted/billing/stripe-client";

/**
 * Called when the user returns from a paid Checkout. Mirrors their
 * subscription from Stripe right away and returns `{ active }`, which is
 * false while Stripe is still settling the payment.
 */
export const POST = apiHandler(async (request) => {
    if (!env.IS_HOSTED || !env.BILLING_ENABLED) {
        throw new AppError(ErrorCode.NOT_FOUND, "Billing is not enabled", 404);
    }
    if (!isStripeConfigured()) {
        throw new AppError(
            ErrorCode.SERVICE_UNAVAILABLE,
            "Billing is not configured on this instance",
            503,
        );
    }

    const session = await requireApiSession(request);
    return NextResponse.json({
        active: await syncPaidSubscription(session.user.id),
    });
});
