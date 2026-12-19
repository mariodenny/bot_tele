Use this kind of directory structure
-> use MVC but dont use ORM yet , we still on progress, we still using RAW Query
-> use Service as business logic, use Repository as database module
-> each Features has it own modules folder
-> dont use ts,tsx,jsx , use js and express with module type
app.js
db.js
.env
.env.example
.gitignore
node_modules/
modules/
    -auth/
        --AuthController
        --AuthServices
        --AuthRepository
        --AuthRoutes
    -setting/
        --SettinController
        --SettingService
        --SettingRepository
        --SettingRoutes
    -hris/
        --HrisController
        --HrisService
        --HrisRepository
        --HrisRoutes
--routes(public routes that handle all routes)
