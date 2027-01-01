/** 部品に自動で入るアイコン。 */
import { AlertTriangleIcon, CheckCircleIcon, InfoIcon, LinkIcon, LockIcon, MailIcon, PhoneIcon, SearchIcon, XCircleIcon } from '../../icons/switchable';
import type { IconSet } from './Icon';

export const iconSet: IconSet = {
  info: InfoIcon,
  success: CheckCircleIcon,
  warning: AlertTriangleIcon,
  danger: XCircleIcon,
  search: SearchIcon,
  email: MailIcon,
  password: LockIcon,
  tel: PhoneIcon,
  url: LinkIcon,
};
