import type { Command } from 'orgnote-api';
import { DefaultCommands, RouteNames, i18n } from 'orgnote-api';
import type { Router } from 'vue-router';
import { isAuthenticated, isNotAuthenticated } from './command-guards';

export const createAuthCommands = (router: Router): Command[] => {
  const logoutCommand: Command = {
    command: DefaultCommands.LOGOUT,
    title: i18n.AUTH_LOGOUT,
    description: i18n.AUTH_LOGOUT_DESCRIPTION,
    group: i18n.AUTH_GROUP,
    icon: 'logout',
    hide: isNotAuthenticated,
    disabled: isNotAuthenticated,
    handler: (api) => api.core.useAuth().logout(),
  };

  const loginCommand: Command = {
    command: DefaultCommands.LOGIN,
    title: i18n.AUTH_LOGIN,
    description: i18n.AUTH_LOGIN_DESCRIPTION,
    group: i18n.AUTH_GROUP,
    icon: 'login',
    hide: isAuthenticated,
    disabled: isAuthenticated,
    handler: () => {
      router.push({ name: RouteNames.AuthPage, params: { initialProvider: 'github' } });
    },
  };

  const removeAccountCommand: Command = {
    command: DefaultCommands.REMOVE_ACCOUNT,
    title: i18n.REMOVE_ACCOUNT,
    description: i18n.AUTH_REMOVE_ACCOUNT_DESCRIPTION,
    group: i18n.AUTH_GROUP,
    icon: 'person_remove',
    hide: isNotAuthenticated,
    disabled: isNotAuthenticated,
    handler: async (api) => {
      const auth = api.core.useAuth();
      const accountInDialog = auth.user?.id;
      const confirmed = await api.ui.useConfirmationModal().confirm({
        title: i18n.REMOVE_ACCOUNT,
        message: i18n.REMOVE_ACCOUNT_WARNING,
      });
      if (confirmed && accountInDialog && auth.user?.id === accountInDialog) await auth.removeUserAccount();
    },
  };

  return [logoutCommand, loginCommand, removeAccountCommand];
};
