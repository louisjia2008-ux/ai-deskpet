import { useState } from 'react';
import type { JSX } from 'react';
import { Cube, GameController, MapTrifold } from '@phosphor-icons/react';
import type { ResolvedLocale } from '../../shared';
import { MinecraftCompanionPanel } from './MinecraftCompanionPanel';
import { MinecraftWorldPanel } from './MinecraftWorldPanel';

interface MinecraftPageProps {
  locale: ResolvedLocale;
  t: (key: string) => string;
  onDedicatedSettings?: () => void;
  initialTab?: 'world' | 'companion';
}

export const MinecraftPage = ({ locale, t, onDedicatedSettings, initialTab = 'world' }: MinecraftPageProps): JSX.Element => {
  const [tab, setTab] = useState<'world' | 'companion'>(initialTab);
  return <section className="minecraft-page">
    <header className="mc-header">
      <h1 aria-label={t('minecraft.title')}><Cube size={24} weight="duotone" />Minecraft</h1>
      <div role="tablist" aria-label={locale === 'en' ? 'Minecraft' : 'Minecraft 页面'}>
        <button role="tab" aria-selected={tab === 'world'} onClick={() => setTab('world')}><MapTrifold size={17} weight="duotone"/>她的世界</button>
        <button role="tab" aria-selected={tab === 'companion'} onClick={() => setTab('companion')}><GameController size={17} weight="duotone"/>{locale === 'en' ? 'Play together' : '一起玩'}</button>
      </div>
    </header>
    {tab === 'world' ? <MinecraftWorldPanel /> : <MinecraftCompanionPanel locale={locale} {...(onDedicatedSettings ? { onDedicatedSettings } : {})} />}
  </section>;
};
