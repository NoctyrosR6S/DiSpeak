; Pages d'accueil et de fin personnalisées avec l'identité visuelle DiSpeak.
; electron-builder fournit MUI2.nsh et appelle ces macros aux emplacements prévus.

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Bienvenue dans DiSpeak"
  !define MUI_WELCOMEPAGE_TEXT "Installe DiSpeak pour retrouver ta team dans des salons vocaux, utiliser ta caméra et partager ton écran.$\r$\n$\r$\nL'assistant va te guider. Tu pourras choisir le dossier d'installation à l'étape suivante."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE "DiSpeak est prêt !"
  !define MUI_FINISHPAGE_TEXT "L'installation est terminée.$\r$\n$\r$\nTu peux maintenant lancer DiSpeak et rejoindre tes amis."
  !define MUI_FINISHPAGE_RUN "$INSTDIR\DiSpeak.exe"
  !define MUI_FINISHPAGE_RUN_TEXT "Lancer DiSpeak maintenant"
  !insertmacro MUI_PAGE_FINISH
!macroend
