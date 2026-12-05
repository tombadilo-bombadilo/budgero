import { IS_SELF_HOSTABLE_BUILD } from '@shared/lib/env';
import SelfHostAdminUsers from '@pages/admin/SelfHostAdminUsers';
import { Trans } from '@lingui/react/macro';
import { RefreshCw } from 'lucide-react';
import { Button } from '@shared/ui/button';
import { AdminPage } from '@pages/admin/components/admin-ui';
import { useAdminUsersState } from './useAdminUsersState';
import { UsersTable } from './UsersTable';
import { UserDetailsDialog } from './UserDetailsDialog';
import { ActionDialog } from './ActionDialog';
import { InactiveUsersCard } from './InactiveUsersCard';

export default function AdminUsers() {
  // All hooks must be called before any early returns
  const {
    loading,
    searchTerm,
    selectedUser,
    selectedUserDetails,
    detailsLoading,
    detailsError,
    actionDialog,
    betaDays,
    filteredUsers,
    setSearchTerm,
    setBetaDays,
    loadUsers,
    openUserDetails,
    closeUserDetails,
    openActionDialog,
    closeActionDialog,
    handleAction,
    syncClerkUsers,
    syncLemonSqueezy,
    copyUserId,
  } = useAdminUsersState();

  // Early return for self-hostable build after all hooks
  if (IS_SELF_HOSTABLE_BUILD) {
    return <SelfHostAdminUsers />;
  }

  return (
    <AdminPage
      title={<Trans>Users</Trans>}
      description={<Trans>Manage user accounts and access levels</Trans>}
      actions={
        <>
          <Button onClick={syncClerkUsers} size="sm" variant="outline">
            <RefreshCw className="mr-2 h-4 w-4" />
            <Trans>Sync Clerk Users</Trans>
          </Button>
          <Button onClick={syncLemonSqueezy} size="sm" variant="outline">
            <RefreshCw className="mr-2 h-4 w-4" />
            <Trans>Sync Subscriptions</Trans>
          </Button>
          <Button onClick={() => void loadUsers()} size="sm" variant="outline">
            <RefreshCw className="mr-2 h-4 w-4" />
            <Trans>Refresh</Trans>
          </Button>
        </>
      }
    >
      <UsersTable
        users={filteredUsers}
        loading={loading}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        onViewDetails={openUserDetails}
        onAction={openActionDialog}
        onCopyId={copyUserId}
      />

      <InactiveUsersCard onPurged={loadUsers} />

      <UserDetailsDialog
        user={selectedUser}
        details={selectedUserDetails}
        loading={detailsLoading}
        error={detailsError}
        onRetry={() => selectedUser && openUserDetails(selectedUser)}
        onClose={closeUserDetails}
        onAction={openActionDialog}
        onCopyId={copyUserId}
      />

      <ActionDialog
        dialog={actionDialog}
        betaDays={betaDays}
        onBetaDaysChange={setBetaDays}
        onConfirm={handleAction}
        onClose={closeActionDialog}
      />
    </AdminPage>
  );
}
