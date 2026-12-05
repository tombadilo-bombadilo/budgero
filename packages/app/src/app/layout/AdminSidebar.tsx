import { Trans, useLingui } from '@lingui/react/macro';
import { cloneElement, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@shared/lib/utils';
import { Users, Shield, Home, LogOut, Database, ChevronLeft } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { useLogout } from '@entities/user/api/useAuth';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@shared/ui/tooltip';

export default function AdminSidebar() {
  const { t } = useLingui();

  const adminRoutes = [
    {
      path: '/admin',
      label: t`Dashboard`,
      icon: Home,
      exact: true,
    },
    {
      path: '/admin/users',
      label: t`Users`,
      icon: Users,
    },
    {
      path: '/admin/database',
      label: t`Database`,
      icon: Database,
    },
  ];

  const location = useLocation();
  const logout = useLogout();
  const [collapsed, setCollapsed] = useState(false);

  const isActive = (path: string, exact = false) => {
    if (exact) {
      return location.pathname === path;
    }
    return location.pathname.startsWith(path);
  };

  return (
    <TooltipProvider>
      <div
        className={cn(
          'bg-card border-r flex flex-col transition-all duration-300 ease-in-out',
          collapsed ? 'w-16' : 'w-64'
        )}
      >
        {/* Admin Header */}
        <div className="border-b p-3">
          <div
            className={cn(
              'flex items-center',
              collapsed ? 'justify-center' : 'justify-between gap-2'
            )}
          >
            <div className={cn('flex items-center gap-2', collapsed && 'justify-center')}>
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Shield className="h-4 w-4" />
              </span>
              {!collapsed && (
                <div>
                  <h2 className="font-semibold text-sm leading-tight">
                    <Trans>Admin Panel</Trans>
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    <Trans>Budgero Management</Trans>
                  </p>
                </div>
              )}
            </div>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={() => setCollapsed((prev) => !prev)}
              className={cn(
                'ml-auto text-muted-foreground hover:text-foreground transition-transform',
                collapsed && 'rotate-180'
              )}
              aria-label={collapsed ? t`Expand sidebar` : t`Collapse sidebar`}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Navigation */}
        <nav className={cn('flex-1 space-y-1', collapsed ? 'px-2 py-4' : 'p-4')}>
          {adminRoutes.map((route) => {
            const Icon = route.icon;
            const active = isActive(route.path, route.exact);

            const link = (
              <Link
                to={route.path}
                className={cn(
                  'flex items-center rounded-lg text-sm font-medium transition-colors',
                  collapsed ? 'justify-center px-2 py-2' : 'gap-3 px-3 py-2',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="w-4 h-4" />
                {!collapsed && <span>{route.label}</span>}
                {collapsed && <span className="sr-only">{route.label}</span>}
              </Link>
            );

            if (collapsed) {
              return (
                <Tooltip key={route.path} delayDuration={200}>
                  <TooltipTrigger asChild>{link}</TooltipTrigger>
                  <TooltipContent side="right" align="center">
                    {route.label}
                  </TooltipContent>
                </Tooltip>
              );
            }

            return cloneElement(link, { key: route.path });
          })}
        </nav>

        {/* Footer Actions */}
        <div className={cn('border-t space-y-2', collapsed ? 'px-2 py-3' : 'p-4')}>
          <Tooltip delayDuration={200}>
            <TooltipTrigger asChild>
              <Link to="/dashboard">
                <Button
                  variant="outline"
                  className={cn('w-full', collapsed ? 'justify-center' : 'justify-start')}
                  size="sm"
                >
                  <Home className={cn('w-4 h-4', !collapsed && 'mr-2')} />
                  {!collapsed && t`Back to App`}
                  {collapsed && (
                    <span className="sr-only">
                      <Trans>Back to App</Trans>
                    </span>
                  )}
                </Button>
              </Link>
            </TooltipTrigger>
            {collapsed && (
              <TooltipContent side="right">
                <Trans>Back to App</Trans>
              </TooltipContent>
            )}
          </Tooltip>
          <Tooltip delayDuration={200}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                className={cn(
                  'w-full text-red-600 hover:text-red-700 hover:bg-red-500/10 dark:text-red-400',
                  collapsed ? 'justify-center' : 'justify-start'
                )}
                size="sm"
                onClick={() => logout.mutate()}
              >
                <LogOut className={cn('w-4 h-4', !collapsed && 'mr-2')} />
                {!collapsed && t`Logout`}
                {collapsed && (
                  <span className="sr-only">
                    <Trans>Logout</Trans>
                  </span>
                )}
              </Button>
            </TooltipTrigger>
            {collapsed && (
              <TooltipContent side="right">
                <Trans>Logout</Trans>
              </TooltipContent>
            )}
          </Tooltip>
        </div>
      </div>
    </TooltipProvider>
  );
}
