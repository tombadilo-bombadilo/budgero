import { msg } from '@lingui/core/macro';
import type { MessageDescriptor } from '@lingui/core';
import {
  Activity,
  User,
  CreditCard,
  Shield,
  Users,
  Inbox,
  Tag,
  ArchiveRestore,
  History,
  Database,
  SlidersHorizontal,
  Coins,
  Layers,
  RefreshCw,
  Plug,
  Bot,
  Building2,
  Palette,
  Info,
  FileText,
  SquarePlus,
  LayoutGrid,
  Scale,
  KeyRound,
  type LucideIcon,
} from 'lucide-react';

export interface NavRouteItem {
  to: string;
  icon: LucideIcon;
  label: MessageDescriptor;
  exact?: boolean;
  selfHostHidden?: boolean;
  devOnly?: boolean;
  beta?: boolean;
}

/** Household settlement: who owes whom for shared expenses (a report). */
export const NAV_HOUSEHOLD_SETTLEMENT: NavRouteItem = {
  to: '/reports/settlement',
  icon: Scale,
  label: msg`Household settlement`,
  beta: true,
};

/** Settings → Workspaces: members and invites. */
export const NAV_WORKSPACES: NavRouteItem = {
  to: '/settings/workspaces',
  icon: Users,
  label: msg`Workspaces`,
};

/** Reports submenu links (all indented `ml-4 mr-2`). */
export const NAV_REPORTS: NavRouteItem[] = [
  { to: '/reports', icon: FileText, label: msg`All reports` },
  { to: '/reports/question/new', icon: SquarePlus, label: msg`New question` },
  { to: '/reports/dashboards', icon: LayoutGrid, label: msg`Custom Dashboards`, exact: false },
  NAV_HOUSEHOLD_SETTLEMENT,
];

/** Top-level sidebar links for budget tools that used to live under Settings. */
export const NAV_MAIN_TOOLS: NavRouteItem[] = [
  { to: '/recurring', icon: RefreshCw, label: msg`Recurring` },
  { to: '/imports', icon: Inbox, label: msg`Imports` },
];

export interface NavSettingsGroup {
  id: 'budget' | 'connections' | 'data' | 'account' | 'app';
  title: MessageDescriptor;
  items: NavRouteItem[];
}

/** Settings sections, in menu order. `selfHostHidden` items are dropped in self-host builds. */
export const NAV_SETTINGS_GROUPS: NavSettingsGroup[] = [
  {
    id: 'budget',
    title: msg({ message: 'Budget', context: 'settings-section' }),
    items: [
      { to: '/settings/budget', icon: SlidersHorizontal, label: msg`Budget Settings` },
      { to: '/settings/currencies', icon: Coins, label: msg`Currencies` },
      { to: '/settings/payees', icon: User, label: msg`Payees` },
      { to: '/settings/labels', icon: Tag, label: msg`Labels` },
      { to: '/settings/rules', icon: Layers, label: msg`Rules` },
      NAV_WORKSPACES,
    ],
  },
  {
    id: 'connections',
    title: msg({ message: 'Connections', context: 'settings-section' }),
    items: [
      { to: '/settings/bank-sync', icon: Building2, label: msg`Bank sync`, beta: true },
      { to: '/settings/ai', icon: Bot, label: msg`AI Assistant` },
      { to: '/settings/api', icon: Plug, label: msg`Push API` },
      { to: '/settings/access-keys', icon: KeyRound, label: msg`Access keys` },
    ],
  },
  {
    id: 'data',
    title: msg({ message: 'Data & backups', context: 'settings-section' }),
    items: [
      { to: '/settings/data', icon: Database, label: msg`Data Management` },
      { to: '/settings/sync', icon: Activity, label: msg`Sync status` },
      {
        to: '/settings/sync/history',
        icon: ArchiveRestore,
        label: msg`Earlier versions`,
        beta: true,
      },
      { to: '/settings/audit-log', icon: History, label: msg`Audit Log` },
    ],
  },
  {
    id: 'account',
    title: msg({ message: 'Account', context: 'settings-section' }),
    items: [
      {
        to: '/settings/account',
        icon: User,
        label: msg({ message: 'Account', context: 'settings-section' }),
        selfHostHidden: true,
      },
      {
        to: '/settings/subscription',
        icon: CreditCard,
        label: msg`Subscription`,
        selfHostHidden: true,
      },
      { to: '/settings/security', icon: Shield, label: msg`Security & Privacy` },
    ],
  },
  {
    id: 'app',
    title: msg({ message: 'App', context: 'settings-section' }),
    items: [
      { to: '/settings/appearance', icon: Palette, label: msg`Appearance` },
      { to: '/settings/about', icon: Info, label: msg`About` },
    ],
  },
];

/** The settings groups for this build, with self-host-hidden items removed. */
export function settingsGroupsFor(selfHost: boolean): NavSettingsGroup[] {
  return NAV_SETTINGS_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !(selfHost && item.selfHostHidden)),
  })).filter((group) => group.items.length > 0);
}
