import { CreditCardOutlined, BankOutlined, FileTextOutlined, CarOutlined, HomeOutlined, BarChartOutlined, ProfileOutlined, CalculatorOutlined } from '@ant-design/icons';

// The 8 Product Type buttons shared by the agent New Lead page and the public
// referral form (same order as the mobile app). 'loan_<group>' tabs map to
// productType 'loan', 'account_<group>' tabs to productType 'account'.
export const PRODUCT_TABS = [
  { value: 'credit_card',      label: 'Credit Card',      icon: <CreditCardOutlined />, activeColor: '#7C3AED', activeBg: '#f3e8ff', activeBorder: '#7C3AED' },
  { value: 'loan_personal',    label: 'Personal Loan',    icon: <FileTextOutlined />,   activeColor: '#15803d', activeBg: '#f0fdf4', activeBorder: '#22c55e' },
  { value: 'loan_car',         label: 'Car Loan',         icon: <CarOutlined />,        activeColor: '#1d4ed8', activeBg: '#eff6ff', activeBorder: '#3b82f6' },
  { value: 'loan_mortgage',    label: 'Mortgage',         icon: <HomeOutlined />,       activeColor: '#be123c', activeBg: '#fff1f2', activeBorder: '#f43f5e' },
  { value: 'loan_business',    label: 'Business Loan',    icon: <BarChartOutlined />,   activeColor: '#b45309', activeBg: '#fffbeb', activeBorder: '#f59e0b' },
  { value: 'account_personal', label: 'Personal Account', icon: <ProfileOutlined />,    activeColor: '#0e7490', activeBg: '#ecfeff', activeBorder: '#06b6d4' },
  { value: 'account_business', label: 'Business Account', icon: <BankOutlined />,       activeColor: '#4338ca', activeBg: '#eef2ff', activeBorder: '#6366f1' },
  { value: 'loan_pos',         label: 'POS Loan',         icon: <CalculatorOutlined />, activeColor: '#a21caf', activeBg: '#fdf4ff', activeBorder: '#d946ef' },
];

// LoanProduct.loanCategory is a 10-value enum. Client's grouping:
// Business Loan = business + investor; Car Loan = auto_loan; Mortgage =
// mortgage; POS Loan = pos_loan; everything else (personal/stl/buyout/pdc/
// fresh) stays under Personal Loan.
const LOAN_GROUP_BY_CATEGORY = { business: 'business', investor: 'business', auto_loan: 'car', mortgage: 'mortgage', pos_loan: 'pos' };
export const loanGroupOf = (loanCategory) => LOAN_GROUP_BY_CATEGORY[loanCategory] || 'personal';

// AccountProduct.accountCategory → button. Personal Account covers current +
// savings (the user then picks which); Business Account is business only.
export const accountGroupOf = (accountCategory) => (accountCategory === 'business' ? 'business' : 'personal');

// productType sent to the API for a given button value.
export const productTypeOfTab = (tab) => (tab === 'credit_card' ? 'credit_card' : tab.startsWith('account_') ? 'account' : 'loan');

// Text label for a LoanProduct.loanCategory value.
export const loanCategoryLabel = (loanCategory) => (
  { mortgage: 'Mortgage', business: 'Business', investor: 'Investor', auto_loan: 'Car Loan', pos_loan: 'POS Loan' }[loanCategory] || 'Personal'
);
