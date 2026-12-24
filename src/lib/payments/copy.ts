import type { CardState } from "./blitz";

/**
 * What the public pages say about paying. It follows the live checkout: once
 * card checkout (Blitz) is switched on it replaces every app rail, so the
 * copy switches with it and never promises a method the checkout no longer
 * offers. Off, it describes the PayPal and Venmo flow as before. Paused, it
 * adds what stays true for buyers who paid by card before.
 */
export function paymentCopy(card: CardState) {
  if (card === "on") {
    return {
      terms:
        "Orders are paid by card through our secure checkout. Your order is confirmed automatically as soon as the payment goes through. Prices are set at the time of order.",
      privacyCollect:
        "Your email address, order history, and any details you submit through a warranty claim or contact form. Card payments are handled on our payment provider's secure checkout page, so we never see or store your full card details.",
      privacyShare:
        "Only the providers needed to run the store: our card payment provider, our email provider for order and account delivery emails, and our hosting provider. Each only receives what they need to do their job.",
      refund:
        "Approved refunds are sent back to the card you paid with and typically show up within 5-10 business days, depending on your bank.",
      step: "Check out and pay securely by card. Your order gets a unique tracking code the moment it's placed.",
      faq: "We take debit and credit cards through our secure checkout.",
    };
  }
  const paused = card === "paused";
  return {
    terms:
      "Orders are paid with PayPal or Venmo, using the payment link shown at checkout. Put your order code in the payment note so we can match it. Payments are confirmed manually and your order is held for 48 hours while we confirm. Prices are set at the time of order.",
    privacyCollect:
      "Your email address, order history, and any details you submit through a warranty claim or contact form. Payments are made inside your own payment app (PayPal or Venmo), so we only ever see what that app shows us about the transfer, never your card or bank details." +
      (paused ? " Card payments are paused for now. Earlier ones were handled on our payment provider's secure checkout page, so we never saw or stored full card details." : ""),
    privacyShare:
      "Only the providers needed to run the store: the payment app you choose to pay with (PayPal or Venmo), our email provider for order and account delivery emails, and our hosting provider. Each only receives what they need to do their job.",
    refund: paused
      ? "Approved refunds are sent back the way you paid (PayPal, Venmo or the card you used) and typically show up within 5-10 business days, depending on that service and your bank."
      : "Approved refunds are sent back through the same app you paid with (PayPal or Venmo) and typically show up within 5-10 business days, depending on that app and your bank.",
    step: "Check out and pay with PayPal or Venmo. Your order gets a unique tracking code the moment it's placed, put it in the payment note.",
    faq: "You can pay with PayPal or Venmo, whichever you prefer. Pick one at checkout and we'll give you the payment link plus your order code to put in the note." +
      (paused ? " Card payments are paused for now." : ""),
  };
}
