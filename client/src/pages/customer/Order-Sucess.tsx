import { CheckCircle2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { Button } from "../../components/ui/button";
import { confirmCheckout } from "../../features/customer/cart-and-checkout/api";

const pageWrapClass =
  "flex min-h-screen items-center justify-center bg-background px-4";
const cardClass =
  "w-full max-w-xl space-y-5 border border-border bg-card p-8 text-center";
const iconWrapClass =
  "mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary";
const titleClass = "text-2xl font-semibold text-foreground";
const textClass = "text-sm text-muted-foreground";
const buttonRowClass = "flex flex-col gap-3 sm:flex-row sm:justify-center";
const buttonClass = "rounded-none";

export default function CustomerOrderSuccessPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<"loading" | "success" | "cancelled" | "error">(
    "success",
  );

  useEffect(() => {
    const paymentState = searchParams.get("payment");
    const orderId = searchParams.get("orderId");
    const checkoutSessionId = searchParams.get("checkout_session_id") || "";

    if (!paymentState) {
      setStatus("success");
      return;
    }

    if (paymentState === "cancelled") {
      setStatus("cancelled");
      setSearchParams({});
      return;
    }

    if (paymentState !== "success" || !orderId) {
      setStatus("error");
      return;
    }

    let isActive = true;

    setStatus("loading");

    void confirmCheckout({
      orderId,
      checkoutSessionId,
    })
      .then(() => {
        if (!isActive) return;
        setStatus("success");
        setSearchParams({});
      })
      .catch(() => {
        if (!isActive) return;
        setStatus("error");
      });

    return () => {
      isActive = false;
    };
  }, [searchParams, setSearchParams]);

  const title =
    status === "loading"
      ? "Confirming payment"
      : status === "cancelled"
        ? "Payment cancelled"
        : status === "error"
          ? "Payment not confirmed"
          : "Order placed successfully";

  const description =
    status === "loading"
      ? "We are verifying your PayMongo payment now."
      : status === "cancelled"
        ? "The PayMongo checkout was cancelled. Your order was not confirmed."
        : status === "error"
          ? "We could not confirm the payment yet. Please try again from the checkout flow."
          : "Your payment is complete and your order is confirmed.";

  return (
    <div className={pageWrapClass}>
      <div className={cardClass}>
        <div className={iconWrapClass}>
          <CheckCircle2 className="h-8 w-8" />
        </div>

        <div className="space-y-2">
          <h1 className={titleClass}>{title}</h1>
          <p className={textClass}>{description}</p>
        </div>

        <div className={buttonRowClass}>
          <Button asChild className={buttonClass}>
            <Link to="/collection">Continue shopping</Link>
          </Button>

          <Button asChild variant="outline" className={buttonClass}>
            <Link to="/">Go to home</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
