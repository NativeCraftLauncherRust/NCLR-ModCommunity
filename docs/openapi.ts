const json = (schema:object={type:'object'}) => ({description:'Successful response',content:{'application/json':{schema:{...schema}}}})
const error = {description:'API error',content:{'application/json':{schema:{$ref:'#/components/schemas/Error'}}}}
const pageQuery = [{name:'page',in:'query',schema:{type:'integer',minimum:1}},{name:'pageSize',in:'query',schema:{type:'integer',minimum:1,maximum:50}}]
const id = (description:string) => ({name:'id',in:'path',required:true,description,schema:{type:'string'}})
const op = (tag:string,summary:string,parameters:object[]=[],body?:object,status=200) => ({
  tags:[tag],summary,parameters,responses:{[status]:json(),400:error,401:error,403:error,404:error,429:error,500:error},
  ...(body ? {requestBody:{required:true,content:{'application/json':{schema:body}}}} : {})
})
const filters = ['q','type','category','tag','gameVersion','apiVersion','platform','compatibility','license','channel','sort'].map(name=>({name,in:'query',schema:{type:'string'}}))
export default {
  openapi:'3.1.0',
  info:{title:'NCLR Mods Community API',version:'1.0.0',description:'Versioned REST API for the NCLR mod community. Published project data is synchronized from the signed NCLR Registry index. Download links identify link requests and do not claim installation counts.'},
  servers:[{url:'https://mods.nclr.cc.cd'}],
  tags:[{name:'Catalog'},{name:'Account'},{name:'Community'},{name:'Developer'},{name:'Submissions'},{name:'Administration'},{name:'Operations'}],
  paths:{
    '/api/health':{get:op('Operations','Liveness and database check')},
    '/api/v1/status':{get:op('Operations','Service and registry synchronization status')},
    '/api/v1/config':{get:op('Operations','Public site configuration')},
    '/api/v1/openapi.json':{get:op('Operations','This OpenAPI document')},
    '/api/v1/categories':{get:op('Catalog','Registry categories')},
    '/api/v1/featured':{get:op('Catalog','Reviewed featured projects')},
    '/api/v1/mods':{get:op('Catalog','Browse published projects',[...filters,...pageQuery])},
    '/api/v1/search':{get:op('Catalog','Search published projects',[...filters,...pageQuery])},
    '/api/v1/mods/{id}':{get:op('Catalog','Published project detail',[id('Registry project ID')])},
    '/api/v1/mods/{id}/versions':{get:op('Catalog','Project version history',[id('Registry project ID'),...pageQuery])},
    '/api/v1/mods/{id}/versions/{version}':{get:op('Catalog','One project version',[id('Registry project ID'),{name:'version',in:'path',required:true,schema:{type:'string'}}])},
    '/api/v1/download/{fileId}':{get:{tags:['Catalog'],summary:'Redirect to a verified Registry release or approved mirror',parameters:[{name:'fileId',in:'path',required:true,schema:{type:'string'}},{name:'mirror',in:'query',schema:{type:'integer',minimum:0,maximum:7}}],responses:{302:{description:'Fixed verified download URL'},410:{description:'Release is revoked'},404:error}}},
    '/api/v1/media/{path}':{get:op('Catalog','Immutable R2 media when enabled')},
    '/api/v1/me':{get:op('Account','Current account and CSRF token'),patch:op('Account','Update public profile',[],{type:'object',properties:{displayName:{type:'string'},bio:{type:'string'}}})},
    '/api/v1/me/favorites':{get:op('Community','Saved projects',pageQuery),post:op('Community','Save a project',[],{type:'object',required:['projectId'],properties:{projectId:{type:'string'}}},201)},
    '/api/v1/me/favorites/{id}':{delete:op('Community','Remove a saved project',[id('Project ID')])},
    '/api/v1/me/collections':{get:op('Community','Own collections',pageQuery),post:op('Community','Create a collection',[],{type:'object',required:['name','visibility'],properties:{name:{type:'string'},description:{type:'string'},visibility:{enum:['public','private']}}},201)},
    '/api/v1/collections/{id}':{get:op('Community','Collection and visible items',[id('Collection ID')]),patch:op('Community','Update owned collection',[id('Collection ID')]),delete:op('Community','Delete owned collection',[id('Collection ID')])},
    '/api/v1/collections/{id}/items':{post:op('Community','Add a project to a collection',[id('Collection ID')])},
    '/api/v1/collections/{id}/items/{projectId}':{delete:op('Community','Remove a collection item',[id('Collection ID'),{name:'projectId',in:'path',required:true,schema:{type:'string'}}])},
    '/api/v1/users/{username}':{get:op('Community','Public user profile',[{name:'username',in:'path',required:true,schema:{type:'string'}}])},
    '/api/v1/users/{username}/follow':{post:op('Community','Follow an author'),delete:op('Community','Unfollow an author')},
    '/api/v1/me/follows':{get:op('Community','Followed authors',pageQuery)},
    '/api/v1/mods/{id}/comments':{get:op('Community','Visible comments',[id('Registry project ID'),...pageQuery]),post:op('Community','Post a comment',[id('Registry project ID')],{type:'object',required:['body'],properties:{body:{type:'string',maxLength:4000}}},201)},
    '/api/v1/comments/{id}':{delete:op('Community','Delete an owned comment',[id('Comment ID')])},
    '/api/v1/reports':{post:op('Community','Report a project, version, comment or user',[],{type:'object',required:['targetType','targetId','category','reason']},201)},
    '/api/v1/me/notifications':{get:op('Account','Notification inbox',pageQuery)},
    '/api/v1/me/notifications/{id}':{patch:op('Account','Mark one notification read',[id('Notification ID')])},
    '/api/v1/me/notifications/read-all':{post:op('Account','Mark all notifications read')},
    '/api/v1/projects':{get:op('Developer','Accessible draft projects',pageQuery),post:op('Developer','Create a project draft',[],{type:'object',required:['id','internalId','name','summary','license'],properties:{id:{type:'string'},internalId:{type:'string'},name:{type:'string'},summary:{type:'string'},description:{type:'string'},license:{type:'string'},categories:{type:'array',items:{type:'string'}},tags:{type:'array',items:{type:'string'}}}},201)},
    '/api/v1/projects/first-release':{post:op('Developer','Create project and queue its first version atomically',[],{
      type:'object',required:['requestId','draft','release'],properties:{requestId:{type:'string',format:'uuid'},id:{type:'string'},
      internalId:{type:'string'},draft:{type:'object',required:['name','summary','license']},release:{type:'object',required:['gameVersions','platforms']},turnstileToken:{type:'string'}}
    },202)},
    '/api/v1/projects/{id}':{get:op('Developer','Draft, official versions, members, and submissions'),patch:op('Developer','Edit owned or maintained draft')},
    '/api/v1/projects/{id}/versions':{post:op('Developer','Submit a version for isolated validation and review',[],undefined,202)},
    '/api/v1/projects/{id}/submissions':{post:op('Developer','Submit metadata or transfer for review',[],undefined,202)},
    '/api/v1/projects/{id}/members':{post:op('Developer','Invite a project maintainer')},
    '/api/v1/projects/{id}/members/accept':{post:op('Developer','Accept a maintainer invitation')},
    '/api/v1/projects/{id}/analytics':{get:op('Developer','Project download-request and favorite aggregates')},
    '/api/v1/submissions/{id}':{get:op('Submissions','Check own project submission or review status',[id('Submission ID')])},
    '/api/v1/submissions/{id}/accept-transfer':{post:op('Submissions','Accept a project ownership transfer',[id('Submission ID')])},
    '/api/v1/uploads':{post:op('Developer','Start private package or image upload',[],{type:'object',required:['name','size','purpose','contentType']},201)},
    '/api/v1/uploads/{id}':{delete:op('Developer','Cancel an unused private upload',[id('Upload ID')])},
    '/api/v1/uploads/{id}/content':{put:op('Developer','Stage bounded raw upload bytes',[id('Upload ID')])},
    '/api/v1/uploads/{id}/complete':{post:op('Developer','Complete and fingerprint staged upload',[id('Upload ID')])},
    '/api/v1/admin/publishing-readiness':{get:op('Administration','Check scoped GitHub staging access')},
    '/api/v1/admin/reviews':{get:op('Administration','Reviewer submission queue',[{name:'status',in:'query',schema:{type:'string'}},...pageQuery])},
    '/api/v1/admin/reviews/{id}/approve':{post:op('Administration','Approve, publish verified asset, and open Registry PR',[id('Submission ID')])},
    '/api/v1/admin/reviews/{id}/reject':{post:op('Administration','Reject with a required reviewer reason',[id('Submission ID')])},
    '/api/v1/admin/projects/{id}/revoke':{post:op('Administration','Create append-only project or version revocation',[id('Project ID')],{type:'object',required:['reason'],properties:{version:{type:'string'},reason:{type:'string'}}},202)},
    '/api/v1/admin/reports':{get:op('Administration','Open community reports',pageQuery),patch:op('Administration','Resolve or dismiss a report')},
    '/api/v1/admin/users':{get:op('Administration','Account and role administration',pageQuery),patch:op('Administration','Disable an account or update allowed roles')},
    '/api/v1/admin/users/{username}/roles':{patch:op('Administration','Grant or revoke reviewer/admin roles')},
    '/api/v1/admin/featured':{get:op('Administration','Featured project slots'),post:op('Administration','Set featured projects'),delete:op('Administration','Remove featured selection')},
    '/api/v1/admin/audit':{get:op('Administration','Operational audit records',pageQuery)},
    '/api/auth/github/start':{get:op('Account','Begin GitHub OAuth with state and PKCE')},
    '/api/auth/github/callback':{get:op('Account','Validated GitHub OAuth callback')},
    '/api/auth/logout':{post:op('Account','Revoke current session')},
    '/api/webhooks/github':{post:op('Operations','Signed, deduplicated GitHub App webhook')}
  },
  components:{schemas:{
    Error:{type:'object',required:['error'],properties:{error:{type:'object',required:['code','message','requestId'],properties:{code:{type:'string'},message:{type:'string'},requestId:{type:'string'}}}}},
    Project:{type:'object',required:['id','internalId','name','summary','license','versions'],properties:{id:{type:'string'},internalId:{type:'string'},name:{type:'string'},summary:{type:'string'},description:{type:'string'},type:{const:'mod'},license:{type:'string'},versions:{type:'array',items:{type:'object'}}}},
    Download:{type:'object',properties:{linkRequests:{type:'integer'},note:{type:'string'}}}
  }}
}
