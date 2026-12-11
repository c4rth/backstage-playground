import { NavContentBlueprint } from '@backstage/plugin-app-react';
import { SidebarLogo } from './SidebarLogo';
import { SidebarSearchModal } from '@backstage/plugin-search';
import {
  Sidebar,
  SidebarDivider,
  SidebarGroup,
  SidebarItem,
  SidebarScrollWrapper,
  SidebarSpace,
} from '@backstage/core-components';
import { RiMenuSearchLine, RiBubbleChartLine } from '@remixicon/react';
import { IconComponent, useApi } from '@backstage/core-plugin-api';
// Permission on menu
import { RequirePermission } from '@backstage/plugin-permission-react';
// Search
import { ApiSearchResultListItem } from '@internal/plugin-api-platform';
import { CatalogSearchResultListItem } from '@backstage/plugin-catalog';
import { TechDocsSearchResultListItem } from '@backstage/plugin-techdocs';
import { McaComponentSearchResultListItem } from '@internal/plugin-mca';
// Admin Tools
import { devToolsAdministerPermission } from '@backstage/plugin-devtools-common';
import { notGuestPermission } from '@internal/plugin-permissions-common';
import { Shortcuts } from '@backstage-community/plugin-shortcuts';
import { coreApis } from '@backstage/frontend-plugin-api';

export const SidebarContent = NavContentBlueprint.make({
  params: {
    component: ({ navItems }) => {
      const nav = navItems.withComponent(item => (
        <SidebarItem icon={() => item.icon} to={item.href} text={item.title} />
      ));

      nav.take('page:search'); // Using search modal instead

      return (
        <Sidebar>
          <SidebarLogo />
          <SidebarGroup to="/search">
            <SidebarSearchModal
              icon={RiMenuSearchLine as IconComponent}
              resultItemComponents={[
                <ApiSearchResultListItem
                  icon={useApi(coreApis.icons).icon('catalog')}
                />,
                <McaComponentSearchResultListItem
                  icon={<RiBubbleChartLine />}
                />,
                <CatalogSearchResultListItem
                  icon={useApi(coreApis.icons).icon('catalog')}
                />,
                <TechDocsSearchResultListItem
                  icon={useApi(coreApis.icons).icon('docs')}
                />,
              ]}
            />
          </SidebarGroup>
          <SidebarDivider />
          {nav.take('page:home')}
          {nav.take('page:api-platform/system-explorer')}
          {nav.take('page:api-platform/service-explorer')}
          {nav.take('page:api-platform/library-explorer')}
          {nav.take('page:api-platform/api-explorer')}
          {nav.take('page:api-platform/mca-api-explorer')}
          {nav.take('page:mca/mca-components')}
          {nav.take('page:mca/mca-basetypes')}
          {nav.take('page:health-dashboards/dashboard-explorer')}
          {nav.take('page:techdocs')}
          {nav.take('page:scaffolder')}
          {nav.take('page:catalog')}
          {nav.take('page:toolkit/toolkit')}
          {/* End global nav */}
          <SidebarScrollWrapper>
            {/* Items in this group will be scrollable if they run out of space */}
          </SidebarScrollWrapper>
          <SidebarSpace />
          <RequirePermission
            permission={notGuestPermission}
            errorPage={<div />}
          >
            <Shortcuts />
          </RequirePermission>
          <SidebarDivider />

          <RequirePermission
            permission={devToolsAdministerPermission}
            errorPage={<div />}
          >
            {nav.take('page:app-visualizer')}
            {nav.take('page:devtools')}
          </RequirePermission>
          {nav.take('page:user-settings')}
        </Sidebar>
      );
    },
  },
});
