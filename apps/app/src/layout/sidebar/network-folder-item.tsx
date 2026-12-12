import { useLocation, useNavigate } from '@tanstack/react-router'
import type { NetworkFolder } from '@/api'
import { SidebarMenuSubButton, SidebarMenuSubItem } from '@/components/ui/sidebar'

export function NetworkFolderItem({
  folder,
  onNavigate
}: {
  folder: NetworkFolder
  onNavigate: ReturnType<typeof useNavigate>
}) {
  const pathname = useLocation({ select: location => location.pathname })

  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        className="cursor-pointer flex items-center pl-2 pr-1 py-4"
        isActive={pathname === `/network/${folder.id}`}
        onClick={() => void onNavigate({ to: '/network/$folderId', params: { folderId: String(folder.id) } })}
      >
        <span className="mr-auto">{folder.name}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )
}
