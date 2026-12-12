import { requestText } from '@aglit-ai/runtime-ui/homepage-demo';
export const initialCheckout = {quantity: 1, cover: 'Forest', express: false, receipt: false};
export type Checkout = typeof initialCheckout;
export const total = (order: Checkout) => 24 * order.quantity + (order.express ? 8 : 0);

// Every edit is a local state transition. The composer never interprets HTML,
// executes terminal commands, opens a URL, or sends an order to a service.
export function checkoutEdit(text: string): Partial<Checkout> | undefined {
  const phrase = requestText(text).toLowerCase();
  const count = /^(?:set (?:the )?quantity to |make it |order )?([123])(?: notebooks?)?$/.exec(phrase);
  if (count) return {quantity: Number(count[1])};
  if (/^(?:make (?:it|the cover) |use )(?:a )?(blue|ocean|coral|green|forest)(?: cover)?$/.test(phrase)) {
    return {cover: phrase.includes('coral') ? 'Coral' : /blue|ocean/.test(phrase) ? 'Ocean' : 'Forest'};
  }
  if (phrase === 'add express shipping') return {express: true};
  if (phrase === 'use free shipping') return {express: false};
  if (phrase === 'reset checkout') return initialCheckout;
}

export function suggestions(order: Checkout) {
  return [
    order.cover === 'Coral' ? 'Make the cover green' : 'Make the cover coral',
    order.quantity === 3 ? 'Set quantity to 1' : 'Set quantity to 3',
    order.express ? 'Use free shipping' : 'Add express shipping',
    'Make the cover blue', 'Reset checkout',
  ];
}

export function Notebook({order}: {order: Checkout}) {
  return <span className="tour-notebook" data-cover={order.cover} aria-hidden="true">
    {Array.from({length: order.quantity}, (_, i) => <span key={i}><b>N</b></span>)}
  </span>;
}

export function CheckoutPage({order, change}: {order: Checkout; change: (patch: Partial<Checkout>) => void}) {
  return <div className="tour-sample-store">
    <div className="tour-store-art"><Notebook order={order}/></div>
    <div className="tour-store-details">
      <span className="tour-shop-brand">Northline</span>
      {order.receipt ? <div role="status">
        <h4>Sample order confirmed</h4>
        <p>{order.quantity} × {order.cover} · ${total(order)}</p>
        <button type="button" onClick={() => change({receipt: false})}>Back to checkout</button>
      </div> : <>
        <h4>Field notebook</h4>
        <p>{order.cover} · $24 each</p>
        <label>Quantity <select value={order.quantity} onChange={event => change({quantity: Number(event.target.value)})}>
          <option>1</option><option>2</option><option>3</option>
        </select></label>
        <p>{order.express ? 'Express shipping · $8' : 'Free shipping'}</p>
        <button type="button" onClick={() => change({receipt: true})}>Place demo order · ${total(order)}</button>
      </>}
    </div>
  </div>;
}
