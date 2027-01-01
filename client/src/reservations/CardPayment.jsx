import { CURRENCY } from '@f1/shared';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js/pure';
import { useState } from 'react';
import { useThemeColors } from './themeColors.js';

const TOKENS = ['primary', 'card', 'foreground', 'muted-foreground', 'destructive', 'input'];
const FORM_OPTIONS = {
  layout: { type: 'tabs' },
  wallets: { applePay: 'never', googlePay: 'never', link: 'never' },
};

/** The script of Stripe, loaded once. After a failure the next attempt loads it again. */
let script = null;
const stripeFor = (publishableKey) => {
  // Without the button that Stripe puts over the page in test mode.
  script ??= loadStripe(publishableKey, { developerTools: { assistant: { enabled: false } } }).catch((error) => {
    script = null;
    throw error;
  });
  return script;
};

function CardForm({ failed, onPay, onProblem, onFail, children }) {
  const stripe = useStripe();
  const elements = useElements();
  const [ready, setReady] = useState(false);

  /** Gives the card to Stripe and returns what stands for it, or `null` if the page already says what is wrong. */
  async function cardToken() {
    const { error: incomplete } = await elements.submit();
    if (incomplete) return null;
    const { error, confirmationToken } = await stripe.createConfirmationToken({ elements });
    if (error) onProblem(error.message);
    return confirmationToken?.id ?? null;
  }

  return (
    <form
      className="mt-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onPay(cardToken);
      }}
    >
      {!ready && !failed && (
        <p role="status" className="text-muted-foreground">
          Loading the card form…
        </p>
      )}
      <PaymentElement
        options={FORM_OPTIONS}
        onReady={() => setReady(true)}
        onLoadError={onFail}
      />
      {children(ready)}
    </form>
  );
}

/**
 * The card form of Stripe. What is typed there goes to Stripe only.
 *
 * @param {object} props
 * @param {string} props.publishableKey
 * @param {number} props.amountCents
 * @param {(cardToken: () => Promise<string | null>) => void} props.onPay
 * @param {(problem: string) => void} props.onProblem
 * @param {(ready: boolean) => import('react').ReactNode} props.children The buttons below it.
 */
export default function CardPayment({ publishableKey, amountCents, onPay, onProblem, children }) {
  const colors = useThemeColors(TOKENS);
  const [failed, setFailed] = useState(false);
  const fail = () => {
    setFailed(true);
    onProblem('The card form could not be loaded. Check your connection and reload the page.');
    return null;
  };
  const [stripe] = useState(() => stripeFor(publishableKey).catch(fail));
  return (
    <Elements
      stripe={stripe}
      options={{
        mode: 'payment',
        amount: amountCents,
        currency: CURRENCY.toLowerCase(),
        allowedPaymentMethodTypes: ['card'],
        locale: 'en',
        appearance: {
          theme: 'flat',
          variables: {
            colorPrimary: colors.primary,
            colorBackground: colors.card,
            colorText: colors.foreground,
            colorTextSecondary: colors['muted-foreground'],
            colorTextPlaceholder: colors['muted-foreground'],
            colorDanger: colors.destructive,
            fontFamily: 'Archivo, system-ui, sans-serif',
            borderRadius: '6px',
          },
          rules: {
            '.Input': { border: `1px solid ${colors.input}` },
            '.Input:focus': { borderColor: colors.primary, boxShadow: `0 0 0 1px ${colors.primary}` },
            '.Input--invalid': { borderColor: colors.destructive, boxShadow: 'none' },
          },
        },
      }}
    >
      <CardForm failed={failed} onPay={onPay} onProblem={onProblem} onFail={fail}>
        {children}
      </CardForm>
    </Elements>
  );
}
