import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { Product, ProductSize } from "../../models/Product";
import { getDbUserFromReq, requireAuth } from "../../middleware/auth";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireFound, requireText } from "../../utils/helpers";
import { User } from "../../models/User";
import { Cart } from "../../models/Cart";
import { AppError } from "../../utils/AppError";
import { Promo } from "../../models/Promo";
import { Order } from "../../models/Order";
import { ok } from "../../utils/envelope";
import {
  createCheckoutSession,
  retrieveCheckoutSession,
} from "../../utils/paymongo";

type UserAddressRow = {
  _id: Types.ObjectId;
  fullName: string;
  address: string;
  state: string;
  postalCode: string;
};

type CheckoutUserRow = {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  addresses: UserAddressRow[];
};

type CartRow = {
  items: Array<{
    product: Types.ObjectId;
    quantity: number;
    color?: string;
    size?: ProductSize;
  }>;
};

type ProductRow = {
  _id: Types.ObjectId;
  title: string;
  price: number;
  salePercentage: number;
  stock: number;
  status: "active" | "inactive";
};

type PromoRow = {
  code: string;
  percentage: number;
  count: number;
  minimumOrderValue: number;
  startsAt: Date;
  endsAt: Date;
};

export const customerCheckoutRouter = Router();

customerCheckoutRouter.use(requireAuth);

customerCheckoutRouter.post(
  "/checkout/create-session",
  asyncHandler(async (req: Request, res: Response) => {
    const dbUser = await getDbUserFromReq(req);
    const addressId = String(req.body.addressId || "").trim();
    const promoCode = String(req.body.promoCode || "")
      .trim()
      .toUpperCase();

    requireText(addressId, "Address is required");

    //get user and cart info

    const [user, cart] = await Promise.all([
      User.findById(dbUser._id)
        .select("name email addresses")
        .lean<CheckoutUserRow | null>(),

      Cart.findOne({ user: dbUser._id }).select("items").lean<CartRow | null>(),
    ]);

    const foundUser = requireFound(user, "user not found", 404);
    const foundCart = requireFound(cart, "Cart not found", 404);

    if (!foundCart.items.length) {
      throw new AppError(400, "Cart is empty");
    }

    const selectedAddress = foundUser.addresses.find(
      (item) => String(item._id) === addressId,
    );

    if (!selectedAddress) {
      throw new AppError(404, "Address not found!!");
    }

    const products = await Product.find({
      _id: { $in: foundCart.items.map((item) => item.product) },
    })
      .select("title price salePercentage stock status")
      .lean<ProductRow[]>();

    const productMap = new Map(
      products.map((item) => [String(item._id), item]),
    );

    let totalItems = 0;
    let subTotal = 0;

    const paymongoItems: Array<{
      name: string;
      quantity: number;
      amount: number;
    }> = [];

    const items = foundCart.items.map((cartItem) => {
      const product = productMap.get(String(cartItem.product));

      if (!product || product.status !== "active") {
        throw new AppError(400, "One or more cart items are not avaibale");
      }

      if (product.stock < cartItem.quantity) {
        throw new AppError(400, "Cart items are out of stock");
      }

      const finalPrice = product.salePercentage
        ? Math.round(
            product.price - (product.price * product.salePercentage) / 100,
          )
        : product.price;

      totalItems += cartItem.quantity;
      subTotal += finalPrice * cartItem.quantity;
      paymongoItems.push({
        name: product.title,
        quantity: cartItem.quantity,
        amount: finalPrice,
      });

      return {
        product: cartItem.product,
        quantity: cartItem.quantity,
      };
    });

    let appliedPromoCode = "";
    let discountAmount = 0;

    if (promoCode) {
      const promo = await Promo.findOne({ code: promoCode })
        .select("code percentage count minimumOrderValue startsAt endsAt")
        .lean<PromoRow | null>();

      const foundPromo = requireFound(promo, "Promo not found", 404);
      const now = new Date();

      if (
        now < foundPromo.startsAt ||
        now > foundPromo.endsAt ||
        foundPromo.count < 1
      ) {
        throw new AppError(400, "promo code is not active");
      }

      if (subTotal < foundPromo.minimumOrderValue) {
        throw new AppError(
          400,
          "Minimum order value for this promo is not at the threesold",
        );
      }

      appliedPromoCode = foundPromo.code;
      discountAmount = Math.round((subTotal * foundPromo.percentage) / 100);
    }

    const totalAmount = Math.max(subTotal - discountAmount, 0);

    const deliveryAddress = [
      selectedAddress.address,
      selectedAddress.state,
      selectedAddress.postalCode,
    ]
      .filter(Boolean)
      .join(", ");

    const order = await Order.create({
      user: dbUser._id,
      customerName: foundUser.name || selectedAddress.fullName,
      customerEmail: foundUser.email || "",
      items,
      totalItems,
      deliveryName: selectedAddress.fullName,
      deliveryAddress,
      promoCode: appliedPromoCode,
      discountAmount,
      totalAmount,
      paymentStatus: "pending",
      orderStatus: "placed",
      paymongoCheckoutSessionId: "",
    });

    try {
      const session = await createCheckoutSession({
        orderId: String(order._id),
        customerName: foundUser.name || selectedAddress.fullName,
        customerEmail: foundUser.email || "",
        items: paymongoItems,
        totalAmount,
      });

      if (!session.checkoutSessionId || !session.checkoutUrl) {
        throw new Error("Invalid PayMongo checkout session");
      }

      order.paymongoCheckoutSessionId = session.checkoutSessionId;
      await order.save();

      res.json(
        ok({
          checkoutUrl: session.checkoutUrl,
          checkoutSessionId: session.checkoutSessionId,
          order: {
            _id: String(order._id),
            totalItems,
            discountAmount,
            totalAmount,
          },
        }),
      );
      return;
    } catch (error) {
      await order.deleteOne();
      throw error;
    }
  }),
);

customerCheckoutRouter.post(
  "/checkout/confirm",
  asyncHandler(async (req: Request, res: Response) => {
    const dbUser = await getDbUserFromReq(req);
    const orderId = String(req.body.orderId || "").trim();
    const checkoutSessionId = String(req.body.checkoutSessionId || "").trim();

    requireText(orderId, "Order id is needed");

    const order = await Order.findOne({ _id: orderId, user: dbUser._id });
    const foundOrder = requireFound(order, "Order not found", 404);

    if (foundOrder.paymentStatus === "paid") {
      res.json(ok({ _id: String(foundOrder._id) }));
      return;
    }

    const resolvedCheckoutSessionId =
      checkoutSessionId || foundOrder.paymongoCheckoutSessionId;

    requireText(
      resolvedCheckoutSessionId,
      "checkoutSessionId is needed",
    );

    if (
      foundOrder.paymongoCheckoutSessionId &&
      foundOrder.paymongoCheckoutSessionId !== resolvedCheckoutSessionId
    ) {
      throw new AppError(400, "Checkout session mismatch");
    }

    const session = await retrieveCheckoutSession(resolvedCheckoutSessionId);
    const sessionAttributes = session.data?.attributes;
    const payment = sessionAttributes?.payments?.[0];
    const paymentStatus = payment?.attributes?.status;
    const paymentIntentStatus =
      sessionAttributes?.payment_intent?.attributes?.status;

    if (paymentStatus !== "paid" && paymentIntentStatus !== "succeeded") {
      throw new AppError(400, "Payment has not been completed yet");
    }

    for (const item of foundOrder.items) {
      const updated = await Product.updateOne(
        {
          _id: item.product,
          stock: { $gte: item.quantity },
        },
        {
          $inc: { stock: -item.quantity },
        },
      );

      if (!updated.matchedCount) {
        throw new AppError(400, "One or more cart items are out of stock");
      }
    }

    if (foundOrder.promoCode) {
      await Promo.updateOne(
        {
          code: foundOrder.promoCode,
          count: { $gt: 0 },
        },
        {
          $inc: { count: -1 },
        },
      );
    }

    await Cart.updateOne({ user: dbUser._id }, { $set: { items: [] } });

    foundOrder.paymentStatus = "paid";
    foundOrder.paymongoCheckoutSessionId = resolvedCheckoutSessionId;
    foundOrder.paymentId =
      payment?.id || sessionAttributes?.payment_intent?.id || foundOrder.paymentId;
    foundOrder.paidAt = payment?.attributes?.paid_at
      ? new Date(payment.attributes.paid_at * 1000)
      : new Date();
    await foundOrder.save();

    res.json(ok({ _id: String(foundOrder._id) }));
  }),
);
