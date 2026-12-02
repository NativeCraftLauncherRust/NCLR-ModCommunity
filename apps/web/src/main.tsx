import { StrictMode, Suspense, lazy, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { Loading, NotFound } from './components/ui'
import { Shell } from './layouts/Shell'
import { PreferencesProvider } from './lib/localize'
import { SessionProvider } from './lib/session'
import './styles/site.css'

function lazyPage<T extends Record<string, unknown>>(load: () => Promise<T>, component: keyof T) {
  return lazy(async () => ({ default: (await load())[component] as ComponentType }))
}

const catalog = () => import('./features/CatalogPages')
const mod = () => import('./features/ModPages')
const info = () => import('./features/InfoPages')
const account = () => import('./features/AccountPages')
const workspaces = () => import('./layouts/Workspace')
const developer = () => import('./features/DeveloperProjects')
const publishing = () => import('./features/PublishingPages')
const moderation = () => import('./features/ModerationPages')
const admin = () => import('./features/AdminPages')

const Home = lazyPage(catalog, 'HomePage')
const Discover = lazyPage(catalog, 'DiscoverPage')
const ModLayout = lazyPage(mod, 'ModLayout')
const Overview = lazyPage(mod, 'OverviewPage')
const Versions = lazyPage(mod, 'VersionsPage')
const Gallery = lazyPage(mod, 'GalleryPage')
const Comments = lazyPage(mod, 'CommentsPage')
const Changelog = lazyPage(mod, 'ChangelogPage')
const Docs = lazyPage(info, 'DocsPage')
const Status = lazyPage(info, 'StatusPage')
const About = lazyPage(info, 'AboutPage')
const Privacy = lazyPage(info, 'PrivacyPage')
const Terms = lazyPage(info, 'TermsPage')
const Guidelines = lazyPage(info, 'GuidelinesPage')
const Login = lazyPage(account, 'LoginPage')
const Settings = lazyPage(account, 'SettingsPage')
const Library = lazyPage(account, 'LibraryPage')
const Notifications = lazyPage(account, 'NotificationsPage')
const UserProfile = lazyPage(account, 'UserProfilePage')
const Collection = lazyPage(account, 'CollectionPage')
const DeveloperLayout = lazyPage(workspaces, 'DeveloperLayout')
const Dashboard = lazyPage(developer, 'DashboardPage')
const Projects = lazyPage(developer, 'ProjectsPage')
const NewProject = lazyPage(publishing, 'NewProjectPage')
const EditProject = lazyPage(developer, 'EditProjectPage')
const SubmitVersion = lazyPage(publishing, 'SubmitVersionPage')
const ProjectAnalytics = lazyPage(publishing, 'ProjectAnalyticsPage')
const AdminLayout = lazyPage(workspaces, 'AdminLayout')
const Administration = lazyPage(moderation, 'AdministrationPage')
const AdminReviews = lazyPage(moderation, 'AdminReviewsPage')
const AdminReports = lazyPage(moderation, 'AdminReportsPage')
const AdminUsers = lazyPage(admin, 'AdminUsersPage')
const AdminProjects = lazyPage(admin, 'AdminProjectsPage')
const AdminAudit = lazyPage(admin, 'AdminAuditPage')

function Pending({ children }: { children: ReactNode }) {
  return <Suspense fallback={<div className="container page-flow standalone"><Loading /></div>}>{children}</Suspense>
}

function App() {
  return <BrowserRouter><PreferencesProvider><SessionProvider>
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Pending><Home /></Pending>} />
        <Route path="discover" element={<Pending><Discover /></Pending>} />
        <Route path="mods/:id" element={<Pending><ModLayout /></Pending>}>
          <Route index element={<Overview />} />
          <Route path="versions" element={<Versions />} />
          <Route path="gallery" element={<Gallery />} />
          <Route path="comments" element={<Comments />} />
          <Route path="changelog" element={<Changelog />} />
        </Route>
        <Route path="docs" element={<Pending><Docs /></Pending>} />
        <Route path="status" element={<Pending><Status /></Pending>} />
        <Route path="about" element={<Pending><About /></Pending>} />
        <Route path="privacy" element={<Pending><Privacy /></Pending>} />
        <Route path="terms" element={<Pending><Terms /></Pending>} />
        <Route path="guidelines" element={<Pending><Guidelines /></Pending>} />
        <Route path="users/:username" element={<Pending><UserProfile /></Pending>} />
        <Route path="collections/:id" element={<Pending><Collection /></Pending>} />
        <Route path="login" element={<Pending><Login /></Pending>} />
        <Route path="settings" element={<Pending><Settings /></Pending>} />
        <Route path="library" element={<Pending><Library /></Pending>} />
        <Route path="notifications" element={<Pending><Notifications /></Pending>} />
        <Route path="dashboard" element={<Pending><DeveloperLayout /></Pending>}>
          <Route index element={<Dashboard />} />
          <Route path="projects" element={<Projects />} />
          <Route path="projects/new" element={<NewProject />} />
          <Route path="projects/:id" element={<EditProject />} />
          <Route path="projects/:id/versions/new" element={<SubmitVersion />} />
          <Route path="projects/:id/analytics" element={<ProjectAnalytics />} />
        </Route>
        <Route path="admin" element={<Pending><AdminLayout /></Pending>}>
          <Route index element={<Administration />} />
          <Route path="reviews" element={<AdminReviews />} />
          <Route path="reports" element={<AdminReports />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="projects" element={<AdminProjects />} />
          <Route path="audit" element={<AdminAudit />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  </SessionProvider></PreferencesProvider></BrowserRouter>
}

const root = document.getElementById('root')!
createRoot(root).render(<StrictMode><App /></StrictMode>)
