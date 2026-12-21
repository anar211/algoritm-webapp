import { Icon, Steps } from '../components/ui';
import { OfficePill } from './Home';
import { openLink } from '../lib/tg';
import { useNav } from '../lib/store';

export function Office() {
  const push = useNav((s) => s.push);
  return (
    <>
      <div className="topbar">
        <h1>Касса</h1>
        <OfficePill />
      </div>
      <section className="office-hero">
        <div className="tiny" style={{ letterSpacing: '0.2em', textTransform: 'uppercase', opacity: 0.7, fontWeight: 700 }}>
          Москва
        </div>
        <h2 style={{ fontSize: 24, marginTop: 6 }}>У метро Вавиловская</h2>
        <p style={{ margin: '8px 0 0', opacity: 0.85 }}>Ежедневно 9:00–23:00 МСК · бесплатная парковка у кассы</p>
        <div className="office-sign">
          <span className="dot lime" /> Вход с вывеской «Дополнительный офис»
        </div>
      </section>

      <div className="section card">
        <h3>Как проходит визит</h3>
        <div className="mt12">
          <Steps
            active={-1}
            items={[
              { t: 'Заявка', s: 'курс на 60 мин' },
              { t: 'Подтверждение', s: 'время и маршрут' },
              { t: 'Касса', s: 'деньги готовы' },
            ]}
          />
        </div>
      </div>

      <div className="section card">
        <h3>Правила визита</h3>
        <ul className="bullets mt8">
          <li>Сначала оставьте заявку — менеджер подтвердит курс и время</li>
          <li>Точный маршрут менеджер пришлёт в чат после подтверждения</li>
          <li>Приезжайте в подтверждённое время — так обмен займёт пару минут</li>
          <li>Сумму подготовим заранее, пересчёт — при вас</li>
          <li>Ветхие купюры привезите все: оценим каждую на месте</li>
        </ul>
      </div>

      <div className="section">
        <div className="section-head">
          <h3>Ориентиры</h3>
        </div>
        <div className="landmarks">
          <div className="landmark">
            <span>01</span>Выход из метро
          </div>
          <div className="landmark" style={{ background: 'linear-gradient(135deg,#7A52F4,#2A1378)' }}>
            <span>02</span>Вывеска «Дополнительный офис»
          </div>
          <div className="landmark" style={{ background: 'linear-gradient(135deg,#3B1BB0,#160A45)' }}>
            <span>03</span>Окно кассы
          </div>
        </div>
      </div>

      <div className="row section">
        <button className="btn btn-ghost grow" onClick={() => openLink('https://yandex.ru/maps/?text=%D0%BC%D0%B5%D1%82%D1%80%D0%BE%20%D0%92%D0%B0%D0%B2%D0%B8%D0%BB%D0%BE%D0%B2%D1%81%D0%BA%D0%B0%D1%8F')}>
          <Icon name="route" size={20} /> Маршрут до метро
        </button>
        <button className="btn btn-primary" onClick={() => push({ name: 'chat' })}>
          <Icon name="chat" size={20} />
        </button>
      </div>
      <p className="muted small center mt12">Точный адрес отправим после оформления заявки.</p>
    </>
  );
}
