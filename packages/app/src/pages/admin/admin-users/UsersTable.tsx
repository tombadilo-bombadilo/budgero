import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';
import { Input } from '@shared/ui/input';
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@shared/ui/table';
import { RefreshCw, Search, Users } from 'lucide-react';
import { AdminCard, EmptyState } from '@pages/admin/components/admin-ui';
import type { User, ActionType } from '@features/admin/model/admin-users';
import { UserTableRow } from './UserTableRow';

interface UsersTableProps {
  users: User[];
  loading: boolean;
  searchTerm: string;
  onSearchChange: (value: string) => void;
  onViewDetails: (user: User) => void;
  onAction: (type: ActionType, user: User) => void;
  onCopyId: (userId: string) => void;
}

export const UsersTable = React.memo(function UsersTable({
  users,
  loading,
  searchTerm,
  onSearchChange,
  onViewDetails,
  onAction,
  onCopyId,
}: UsersTableProps) {
  const { t } = useLingui();

  return (
    <AdminCard
      icon={Users}
      tone="blue"
      title={<Trans>All Users</Trans>}
      description={
        loading
          ? t`Loading...`
          : plural(users.length, {
              one: `# user found`,
              other: `# users found`,
            })
      }
      actions={
        <div className="relative w-64 max-w-full">
          <Search
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="admin-user-search"
            placeholder={t`Search by ID, email, or name...`}
            aria-label={t`Search users`}
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            className="h-9 pl-9"
          />
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <RefreshCw className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : users.length === 0 ? (
        <EmptyState icon={Users}>
          <Trans>No users found</Trans>
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader className="bg-muted/50">
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>
                  <Trans>User</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Status</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Subscription</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Joined</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Details</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>Actions</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((user) => (
                <UserTableRow
                  key={user.id}
                  user={user}
                  onViewDetails={onViewDetails}
                  onAction={onAction}
                  onCopyId={onCopyId}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </AdminCard>
  );
});
