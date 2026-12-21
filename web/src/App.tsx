import { Component, useEffect, useRef, type ReactNode } from 'react';
import { Icon, Toast } from './components/ui';
import { useNav, useSource, type Route, type Tab } from './lib/store';
import { useConfig, useDeals } from './lib/hooks';
import { devFlags, haptic, startParam } from './lib/tg';
import { Home } from './screens/Home';
import { Exchange } from './screens/Exchange';
import { Invoice, Worn, Xfer } from './screens/Services';
import { DealScreen, Deals } from './screens/Deals';
import { Chat } from './screens/Chat';
import { Office } from './screens/Office';
import { Alerts } from './screens/Alerts';

const PRODUCT_ROUTE: Record<string, Route> = {
  cash: { name: 'cash' },
  usdt: { name: 'usdt', cashCur: 'RUB' },
  worn: { name: 'worn' },
  invoice: { name: 'invoice' },
  xfer: { name: 'xfer' },
  manager: { name: 'chat' },
};

/** Deep-links: startapp=<product>__src_<source>, ?p=…&src=…, ?deal=, ?chat=1, ?tab=deals. Неизвестное — главная. */
function initialStack(): Route[] {
  const home: Route = { name: 'tab', tab: 'home' };
  const q = new URLSearchParams(location.search);
  const deal = Number(q.get('deal'));
  if (q.get('chat') === '1') return [{ name: 'tab', tab: 'chat' }, ...(deal > 0 ? [{ name: 'chat', dealId: deal } as Route] : [])];
  if (deal > 0 && Number.isSafeInteger(deal)) return [{ name: 'tab', tab: 'deals' }, { name: 'deal', id: deal }];
  if (q.get('tab') === 'deals') return [{ name: 'tab', tab: 'deals' }];
  const sp = startParam();
  const m = sp ? /^([a-z]+)(?:__src_([a-z0-9_-]{1,32}))?$/i.exec(sp) : null;
  if (m) {
    useSource.getState().set(m[2] ?? null);
    const r = PRODUCT_ROUTE[m[1].toLowerCase()];
    if (r) return r.name === 'chat' ? [{ name: 'tab', tab: 'chat' }] : [home, r];
  }
  return [home];
}

const TABS: { tab: Tab; t: string; icon: string }[] = [
  { tab: 'home', t: 'Курс', icon: 'home' },
  { tab: 'deals', t: 'Заявки', icon: 'list' },
  { tab: 'chat', t: 'Менеджер', icon: 'chat' },
  { tab: 'office', t: 'Касса', icon: 'pin' },
];

function TabBar({ current }: { current: Tab }) {
  const tab = useNav((s) => s.tab);
  const { data } = useDeals();
  const active = (data ?? []).filter((d) => ['pending', 'confirmed', 'in_cashdesk'].includes(d.status)).length;
  const idx = Math.max(0, TABS.findIndex((x) => x.tab === current));
  return (
    <nav className="tabbar" aria-label="Разделы">
      <span className="tab-pill" aria-hidden="true" style={{ transform: `translateX(${idx * 100}%)` }} />
      {TABS.map((x) => (
        <button
          key={x.tab}
          className={current === x.tab ? 'on' : ''}
          onClick={() => {
            if (current !== x.tab) haptic.select();
            tab(x.tab);
          }} aria-current={current === x.tab ? 'page' : undefined}>
          <Icon name={x.icon} size={22} />
          {x.t}
          {x.tab === 'deals' && active > 0 && <span className="count">{active}</span>}
        </button>
      ))}
    </nav>
  );
}

function RouteView({ r }: { r: Route }) {
  switch (r.name) {
    case 'cash':
      return <Exchange kind="cash" initialCode={r.code} />;
    case 'usdt':
      return <Exchange kind="usdt" initialCashCur={r.cashCur} />;
    case 'worn':
      return <Worn />;
    case 'invoice':
      return <Invoice />;
    case 'xfer':
      return <Xfer />;
    case 'deal':
      return <DealScreen id={r.id} />;
    case 'chat':
      return <Chat dealId={r.dealId} />;
    case 'alerts':
      return <Alerts />;
    default:
      return null;
  }
}

/** Ошибка рендера не должна оставлять пустой экран: показываем состояние error с выходом на главную. */
class Boundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  componentDidCatch(error: Error) {
    console.error('[ui]', error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="screen">
        <div className="state error card flat">
          <div className="state-ico">!</div>
          <h3>Экран не открылся</h3>
          <p>Попробуйте ещё раз — мы уже знаем о проблеме.</p>
          <button className="btn btn-ghost btn-sm" onClick={() => useNav.getState().reset([{ name: 'tab', tab: 'home' }])}>
            На главную
          </button>
          <p className="tiny muted mt12">{String(this.state.error.message).slice(0, 160)}</p>
        </div>
      </div>
    );
  }
}

export function App() {
  const stack = useNav((s) => s.stack);
  const dir = useNav((s) => s.dir);
  const reset = useNav((s) => s.reset);
  const { data: cfg } = useConfig();
  if (cfg) devFlags.insecure = cfg.insecureDev;
  const inited = useRef(false);
  useEffect(() => {
    if (inited.current) return;
    inited.current = true;
    reset(initialStack());
  }, [reset]);

  const top = stack[stack.length - 1];
  const key = `${stack.length}:${JSON.stringify(top)}`;
  useEffect(() => {
    window.scrollTo({ top: 0 }); // без return: в новых Chrome scrollTo возвращает Promise, а не функцию очистки
  }, [key]);

  return (
    <div className="app">
      {top.name === 'tab' ? (
        <>
          <main key={key} className={`screen ${dir < 0 ? 'back' : ''}`}>
            <Boundary resetKey={key}>
              {top.tab === 'home' && <Home />}
              {top.tab === 'deals' && <Deals />}
              {top.tab === 'chat' && <Chat asTab />}
              {top.tab === 'office' && <Office />}
            </Boundary>
          </main>
          <TabBar current={top.tab} />
        </>
      ) : (
        <main key={key}>
          <Boundary resetKey={key}>
            <RouteView r={top} />
          </Boundary>
        </main>
      )}
      <Toast />
    </div>
  );
}
