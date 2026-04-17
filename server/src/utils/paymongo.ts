function checkEnv(name: string): string {
  const value = String(process.env[name] || "").trim();

  if (!value) {
    throw new Error(`Missing env: ${name}`);
  }

  return value;
}

function getFrontendBaseUrl() {
  const explicitUrl = String(process.env.FRONTEND_URL || "").trim();

  if (explicitUrl) {
    return explicitUrl.replace(/\/$/, "");
  }

  const [fallbackOrigin] = String(
    process.env.CORS_ORIGINS || "http://localhost:5173",
  )
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  return fallbackOrigin.replace(/\/$/, "");
}

async function paymongoRequest<T>({
  path,
  method = "GET",
  body,
}: {
  path: string;
  method?: "GET" | "POST";
  body?: unknown;
}): Promise<T> {
  const secretKey = checkEnv("PAYMONGO_SECRET_KEY");
  const authHeader = `Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`;

  const response = await fetch(`https://api.paymongo.com/v1${path}`, {
    method,
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = (await response.json().catch(() => null)) as
    | {
        errors?: Array<{ detail?: string; code?: string }>;
        message?: string;
      }
    | null;

  if (!response.ok) {
    const firstError = data?.errors?.[0];

    throw new Error(
      firstError?.detail ||
        firstError?.code ||
        data?.message ||
        "PayMongo request failed",
    );
  }

  return data as T;
}

type CreateCheckoutSessionArgs = {
  orderId: string;
  customerName: string;
  customerEmail: string;
  items: Array<{
    name: string;
    quantity: number;
    amount: number;
  }>;
  totalAmount: number;
};

type PaymongoCheckoutSessionResponse = {
  data?: {
    id?: string;
    attributes?: {
      checkout_url?: string;
      payments?: Array<{
        id?: string;
        attributes?: {
          status?: string;
          paid_at?: number;
        };
      }>;
      payment_intent?: {
        id?: string;
        attributes?: {
          status?: string;
        };
      };
    };
  };
};

export async function createCheckoutSession(args: CreateCheckoutSessionArgs) {
  const frontendBaseUrl = getFrontendBaseUrl();
  const successUrl =
    `${frontendBaseUrl}/order-success?payment=success&orderId=` +
    encodeURIComponent(args.orderId);
  const cancelUrl =
    `${frontendBaseUrl}/order-success?payment=cancelled&orderId=` +
    encodeURIComponent(args.orderId);

  const payload = {
    data: {
      attributes: {
        billing: {
          name: args.customerName,
          email: args.customerEmail,
          address: {
            country: "PH",
          },
        },
        send_email_receipt: false,
        show_description: true,
        show_line_items: true,
        description: `Order ${args.orderId.slice(-8).toUpperCase()}`,
        line_items: args.items.map((item) => ({
          currency: "PHP",
          amount: Math.round(item.amount * 100),
          name: item.name,
          quantity: item.quantity,
          description: `${item.quantity} x ${item.name}`,
        })),
        payment_method_types: ["gcash"],
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata: {
          order_id: args.orderId,
          total_amount: String(args.totalAmount),
        },
      },
    },
  };

  const data = await paymongoRequest<PaymongoCheckoutSessionResponse>({
    path: "/checkout_sessions",
    method: "POST",
    body: payload,
  });

  return {
    checkoutSessionId: data.data?.id || "",
    checkoutUrl: data.data?.attributes?.checkout_url || "",
  };
}

export async function retrieveCheckoutSession(checkoutSessionId: string) {
  return paymongoRequest<PaymongoCheckoutSessionResponse>({
    path: `/checkout_sessions/${checkoutSessionId}`,
  });
}
