import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import type { ReactNode } from "react";

const styles = {
  body: {
    backgroundColor: "#0d0e14",
    color: "#f4f4f0",
    fontFamily:
      "'Helvetica Neue', Helvetica, Arial, sans-serif",
    padding: "32px 0",
  },
  container: {
    backgroundColor: "#15161f",
    border: "1px solid #2a2b38",
    borderRadius: "12px",
    margin: "0 auto",
    maxWidth: "520px",
    padding: "40px",
  },
  logo: {
    color: "#e5c56b",
    fontSize: "20px",
    fontWeight: 700 as const,
    letterSpacing: "0.2em",
    margin: "0 0 24px",
  },
  h1: { color: "#f4f4f0", fontSize: "22px", margin: "0 0 16px" },
  text: { color: "#b9bac6", fontSize: "15px", lineHeight: "24px" },
  button: {
    backgroundColor: "#e5c56b",
    borderRadius: "8px",
    color: "#1a1405",
    display: "inline-block",
    fontSize: "15px",
    fontWeight: 600 as const,
    padding: "12px 28px",
    textDecoration: "none",
  },
  code: {
    backgroundColor: "#0d0e14",
    border: "1px solid #2a2b38",
    borderRadius: "8px",
    color: "#e5c56b",
    display: "inline-block",
    fontFamily: "monospace",
    fontSize: "20px",
    letterSpacing: "0.15em",
    padding: "10px 20px",
  },
  hr: { borderColor: "#2a2b38", margin: "28px 0" },
  footer: { color: "#6d6e7a", fontSize: "12px", lineHeight: "18px" },
};

/** Black with a gold edge, for the emails about handing accounts over. */
const BLACK = {
  body: { ...styles.body, backgroundColor: "#000000" },
  container: { ...styles.container, backgroundColor: "#0b0b0c", border: "1px solid #6b5a2c", borderTop: "3px solid #e5c56b" },
};

function Shell({ preview, heading, black, children }: { preview: string; heading: string; black?: boolean; children: ReactNode }) {
  return (
    <Html>
      <Head />
      <Preview>{preview}</Preview>
      <Body style={black ? BLACK.body : styles.body}>
        <Container style={black ? BLACK.container : styles.container}>
          <Text style={styles.logo}>ACCSHOPP</Text>
          <Heading style={styles.h1}>{heading}</Heading>
          {children}
          <Hr style={styles.hr} />
          <Text style={styles.footer}>
            ACCSHOPP, TikTok affiliate accounts. Questions? Just reply to this
            email.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

export function MagicLinkEmail({ url }: { url: string }) {
  return (
    <Shell preview="Your ACCSHOPP sign-in link" heading="Sign in to ACCSHOPP">
      <Text style={styles.text}>
        Click the button below to sign in. This link expires in 24 hours and
        can only be used once.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={url}>
          Sign in
        </Button>
      </Section>
      <Text style={styles.text}>
        If you didn&apos;t request this, you can safely ignore this email.
      </Text>
    </Shell>
  );
}

export function OrderConfirmationEmail(props: {
  orderCode: string;
  item: string;
  totalFormatted: string;
  /** The estimate the order was placed with, or null for an order without one. */
  estimate: string | null;
  statusUrl: string;
}) {
  return (
    <Shell preview={`Payment received for order ${props.orderCode}`} heading="Payment received">
      <Text style={styles.text}>
        We received your payment of {props.totalFormatted} for {props.item}. Your
        order code:
      </Text>
      <Section style={{ margin: "20px 0" }}>
        <Text style={styles.code}>{props.orderCode}</Text>
      </Section>
      <Text style={styles.text}>
        We are preparing your order now.
        {props.estimate
          ? ` Estimated delivery: ${props.estimate}. This is an estimate, not a guarantee.`
          : " Your login details come in a separate message once it is ready."}
      </Text>
      <Text style={styles.text}>
        Your 14-day replacement warranty starts when we send your login details,
        not today.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.statusUrl}>
          Check your order
        </Button>
      </Section>
    </Shell>
  );
}

export function ZelleInstructionsEmail(props: {
  orderCode: string;
  totalFormatted: string;
  recipientName: string;
  recipientHandle: string;
  instructionsUrl: string;
}) {
  return (
    <Shell preview={`Complete your ACCSHOPP order ${props.orderCode}`} heading="Complete your payment via Zelle">
      <Text style={styles.text}>
        Send <strong>{props.totalFormatted}</strong> via Zelle to:
      </Text>
      <Text style={styles.text}>
        Recipient: <strong>{props.recipientName}</strong>
        <br />
        Zelle: <strong>{props.recipientHandle}</strong>
      </Text>
      <Text style={styles.text}>
        <strong>Important:</strong> put this order code in the payment memo so
        we can match your payment:
      </Text>
      <Section style={{ margin: "20px 0" }}>
        <Text style={styles.code}>{props.orderCode}</Text>
      </Section>
      <Text style={styles.text}>
        We confirm Zelle payments manually, usually within a few hours. Your
        order is held for 48 hours.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.instructionsUrl}>
          View payment instructions
        </Button>
      </Section>
    </Shell>
  );
}

export function AppPaymentInstructionsEmail(props: {
  orderCode: string;
  totalFormatted: string;
  methodLabel: string;
  noteLabel: string;
  payUrl: string;
  instructionsUrl: string;
}) {
  return (
    <Shell
      preview={`Complete your ACCSHOPP order ${props.orderCode}`}
      heading={`Complete your payment with ${props.methodLabel}`}
    >
      <Text style={styles.text}>
        Send <strong>{props.totalFormatted}</strong> with {props.methodLabel}:
      </Text>
      <Section style={{ margin: "20px 0" }}>
        <Button style={styles.button} href={props.payUrl}>
          Pay with {props.methodLabel}
        </Button>
      </Section>
      <Text style={styles.text}>
        <strong>Important:</strong> put this order code in the payment{" "}
        {props.noteLabel} so we can match your payment:
      </Text>
      <Section style={{ margin: "20px 0" }}>
        <Text style={styles.code}>{props.orderCode}</Text>
      </Section>
      <Text style={styles.text}>
        We confirm {props.methodLabel} payments manually, usually within a few
        hours. Your order is held for 48 hours.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.instructionsUrl}>
          View payment instructions
        </Button>
      </Section>
    </Shell>
  );
}

export function CredentialsReadyEmail(props: {
  orderCode: string;
  statusUrl: string;
}) {
  return (
    <Shell preview={`Order ${props.orderCode} is prepared`} heading="Your order is prepared">
      <Text style={styles.text}>
        Order <strong>{props.orderCode}</strong> is prepared and checked. Your
        login details come in a separate message.
      </Text>
      <Text style={styles.text}>
        Have a safe place ready for them, such as a password manager.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.statusUrl}>
          Check your order
        </Button>
      </Section>
      <Text style={styles.text}>
        Your 14-day replacement warranty starts when we send your login details.
        Follow the warmup guide before posting.
      </Text>
    </Shell>
  );
}

export function WarrantyClaimUpdateEmail(props: {
  orderCode: string;
  statusLabel: string;
  notes?: string;
  dashboardUrl: string;
}) {
  return (
    <Shell preview="Warranty claim update" heading="Warranty claim update">
      <Text style={styles.text}>
        Your warranty claim on order <strong>{props.orderCode}</strong> is now:{" "}
        <strong>{props.statusLabel}</strong>.
      </Text>
      {props.notes ? <Text style={styles.text}>{props.notes}</Text> : null}
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.dashboardUrl}>
          View details
        </Button>
      </Section>
    </Shell>
  );
}

export function WelcomeDiscountEmail(props: {
  discountCode: string;
  amountFormatted: string;
  shopUrl: string;
}) {
  return (
    <Shell
      preview={`Here's your ${props.amountFormatted} off code`}
      heading={`${props.amountFormatted} off your first account`}
    >
      <Text style={styles.text}>
        Thanks for joining ACCSHOPP. Use this code at checkout for{" "}
        {props.amountFormatted} off your first account:
      </Text>
      <Section style={{ margin: "20px 0" }}>
        <Text style={styles.code}>{props.discountCode}</Text>
      </Section>
      <Text style={styles.text}>
        It's a one-time code tied to this email. Ready when you are.
      </Text>
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.shopUrl}>
          Browse accounts
        </Button>
      </Section>
    </Shell>
  );
}

/** The handover email. It leads to a private page and never carries a sign-in detail. */
export function AccountsReadyEmail(props: {
  orderCode: string;
  product: string;
  count: number;
  units: string;
  lead: string;
  warranty: string[];
  reissue: boolean;
  url: string;
  guideUrl: string;
  supportEmail: string;
  linkDays: number;
}) {
  const word = props.count === 1 ? "account" : "accounts";
  const label = { ...styles.footer, letterSpacing: "0.12em", margin: "0", textTransform: "uppercase" as const };
  const value = { ...styles.text, color: "#f4f4f0", margin: "2px 0 16px" };
  const link = { color: "#e5c56b" };
  return (
    <Shell
      black
      preview={props.reissue ? `A new private link for order ${props.orderCode}` : `Order ${props.orderCode}: open your ${word} on your private page`}
      heading={props.reissue ? "Your new private link" : props.count === 1 ? "Your account is ready" : "Your accounts are ready"}
    >
      <Text style={styles.text}>{props.lead}</Text>
      <Section style={{ margin: "24px 0", padding: "20px 20px 4px", backgroundColor: "#000000", border: "1px solid #3a3320", borderRadius: "10px" }}>
        <Text style={label}>Order</Text>
        <Text style={{ ...value, color: "#e5c56b", fontFamily: "monospace", letterSpacing: "0.12em" }}>{props.orderCode}</Text>
        <Text style={label}>Product</Text>
        <Text style={value}>{props.product}</Text>
        <Text style={label}>In this delivery</Text>
        <Text style={value}>{props.units}</Text>
        <Text style={label}>14-day replacement warranty</Text>
        <Text style={value}>
          {props.warranty.map((line, i) => (
            <span key={i}>
              {i > 0 && <br />}
              {line}
            </span>
          ))}
        </Text>
      </Section>
      <Section style={{ margin: "28px 0", textAlign: "center" }}>
        <Button style={{ ...styles.button, padding: "15px 32px" }} href={props.url}>
          {`Open your ${word}`}
        </Button>
      </Section>
      <Text style={styles.text}>
        We email you a 6 digit code when you open it, so only you can see the details. The link works for {props.linkDays} days.
      </Text>
      <Text style={styles.text}>
        Before you sign in, read the{" "}
        <a href={props.guideUrl} style={link}>
          warm-up guide
        </a>
        . Following it keeps your warranty valid.
      </Text>
      <Text style={styles.text}>
        Need help? Write to{" "}
        <a href={`mailto:${props.supportEmail}`} style={link}>
          {props.supportEmail}
        </a>
        . We never ask for your password or code.
      </Text>
    </Shell>
  );
}

export function AccessCodeEmail({ code }: { code: string }) {
  return (
    <Shell black preview="Your code for your private page" heading="Your code">
      <Text style={styles.text}>Enter this on the page you just opened to see your account details:</Text>
      <Section style={{ margin: "20px 0" }}>
        <Text style={styles.code}>{code}</Text>
      </Section>
      <Text style={styles.text}>It works once, for 10 minutes. We never ask for this code in a message or a call.</Text>
      <Text style={styles.text}>If you did not open that page, you can ignore this email.</Text>
    </Shell>
  );
}

export function AdminNotifyEmail(props: { heading: string; lines: string[]; url: string }) {
  return (
    <Shell preview={props.heading} heading={props.heading}>
      {props.lines.map((line, i) => (
        <Text key={i} style={styles.text}>
          {line}
        </Text>
      ))}
      <Section style={{ margin: "24px 0" }}>
        <Button style={styles.button} href={props.url}>
          Open admin
        </Button>
      </Section>
    </Shell>
  );
}
