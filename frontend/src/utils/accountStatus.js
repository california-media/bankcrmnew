/** active | deleted (by the owner, cannot come back) | rejected (sign-up refused) | inactive (switched off by admin). */
export const accountStatus = (user) => {
  if (user?.isActive) return 'active';
  if (user?.deletedAt) return 'deleted';
  return user?.registrationStatus === 'rejected' ? 'rejected' : 'inactive';
};

export const ACCOUNT_STATUS_LABELS = { active: 'Active', deleted: 'Deleted', rejected: 'Rejected', inactive: 'Inactive' };
