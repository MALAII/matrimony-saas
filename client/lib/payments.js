let razorpayScriptPromise = null;

export function loadRazorpayScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay checkout requires a browser environment.'));
  }
  if (window.Razorpay) {
    return Promise.resolve(true);
  }
  if (razorpayScriptPromise) {
    return razorpayScriptPromise;
  }

  razorpayScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      razorpayScriptPromise = null;
      reject(new Error('Failed to load Razorpay Checkout SDK.'));
    };
    document.body.appendChild(script);
  });

  return razorpayScriptPromise;
}

export async function openRazorpayCheckout({ order, portalName, user, themeColor = '#E11D48' }) {
  await loadRazorpayScript();

  return new Promise((resolve, reject) => {
    const options = {
      key: order.keyId,
      amount: Math.round(Number(order.amount) * 100),
      currency: order.currency || 'INR',
      name: portalName || 'Matrimony Portal',
      description: `${order.plan?.name || order.saasPlan?.name || 'Membership'} Upgrade`,
      order_id: order.orderId,
      prefill: {
        name: user?.personal?.firstName
          ? `${user.personal.firstName} ${user.personal.lastName || ''}`.trim()
          : undefined,
        email: user?.email,
        contact: user?.phone
      },
      theme: { color: themeColor },
      handler: (response) => resolve(response),
      modal: {
        ondismiss: () => reject(new Error('Payment window closed before completion.'))
      }
    };

    const rzp = new window.Razorpay(options);
    rzp.on('payment.failed', (resp) => {
      reject(new Error(resp?.error?.description || 'Razorpay payment failed.'));
    });
    rzp.open();
  });
}
