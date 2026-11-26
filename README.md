# Spölur

Vefapp (PWA) sem býr til göngu- og hlaupaleiðir og hjálpar þér að kanna hverfið þitt.

Appið hét áður Hverfishringur. Vefslóðin er https://smk5bbgrmh-netizen.github.io/spolur/ og geymslunöfnin í símanum halda gamla nafninu svo gögn notenda glatist ekki.

## Hvað appið gerir
**Ný leið**
- **Hringur heim** eftir vegalengd, tíma eða fjölda skrefa, eða **leið á aðra endastöð** (með krók ef þú vilt fara lengra).
- **Skref:** út frá hæð þinni og hraða áætlar appið skrefalengdina (um 40–42% af hæð í göngu, lengri í skokki og hlaupi) og þar með vegalengdina. Hæðin er munuð í símanum. Áætluð skref birtast líka fyrir hverja leið.
- **Taktu mig þangað sem ég hef ekki verið:** hringurinn er beint í átt að ókönnuðum götum.
- **Forðast gengnar götur:** appið prófar 4–5 leiðir og velur þá sem fer mest um nýjar slóðir. „Annar hringur" gefur nýja tillögu.
- **Vegalengd:** innan ±10% af óskaðri vegalengd. Ef aðeins tími er gefinn er leiðin allt að 10% styttri, aldrei lengri. Appið forðast að ganga sömu götu eða stíg fram og til baka.
- **Stopp á leiðinni:** bakarí, kaffihús, ísbúð, sundlaug eða heimilisfang sem þú skrifar inn. Appið velur stað af tegundinni sem passar við vegalengdina og leggur hringinn um hann (út á öðrum boga, heim á hinum).
- **2–3 leiðir til að velja á milli**, hver með sinn lit á kortinu og stutta lýsingu (t.d. „við sjóinn", „upplýst").
- **Hvernig leið?** Við sjóinn, græn svæði, forðast stórar umferðargötur, sem minnstar brekkur, sem flestir áhugaverðir staðir eða upplýstar götur og stígar. Þegar dimmt er velur appið sjálfkrafa upplýstar leiðir eftir föngum.
- **Barnavagn eða hjólastóll:** forðast tröppur og malar- eða moldarstíga (stillingin er munuð).
- **Áhugaverðir staðir á leiðinni:** kaffihús, listaverk, útsýnisstaðir, söfn, sögustaðir, sundlaugar og fleira, á kortinu og í lista.
- **📖 Áhugavert á leiðinni:** staðir og staðreyndir úr Wikipedíu (íslenskri fyrst, annars enskri) sem leiðin fer framhjá. Hægt að lesa fyrir ferð, á leiðinni (bjalla hringir þegar gengið er framhjá og „🔊 Hlusta" les textann upphátt) og eftir á í Sögu.
- **Veður:** hiti, vindur og hálkuviðvörun. Í hvassviðri velur appið leið frá sjónum og lætur þig byrja á móti vindi.
- **Raddleiðsögn** á íslensku meðan þú gengur, með viðvörun ef þú ferð af leið. Einnig hægt að opna í Google Maps eða Apple Maps.
- **Deila leið** með hlekk og **sækja sem GPX** (t.d. í Garmin-úr).
- **Hafna leið** ef þér líst ekki á hana: appið finnur strax aðra og stingur ekki upp á svipaðri leið aftur.
- **Uppáhaldsleiðir:** settu leið í uppáhald (líka gamlar ferðir úr sögunni), gefðu henni nafn og gakktu hana aftur með einum smelli. Appið telur hve oft þú hefur gengið hverja leið.

**Stig og áskoranir**
- 10 stig á km, tvöföld stig á götum sem þú hefur aldrei gengið, ×1,2 / ×1,5 fyrir 3 / 7 daga í röð og +50% Íslandsbónus fyrir að fara út í roki, rigningu, frosti eða myrkri.
- Titlar frá Labbakút upp í Goðsögn, og þrjár nýjar áskoranir á hverjum mánudegi (+50 stig hver).

**Yfirlit**
- Fjöldi ferða, kílómetrar, mínútur og áætluð skref (út frá hæð og meðalhraða hverrar ferðar) fyrir vikuna, mánuðinn, árið eða allt, ásamt meðalvegalengd, lengstu ferð, kílómetrum á nýjum slóðum, dögum í röð, vikuriti og áföngum.

**Hverfið**
- Hlutfall af götum og stígum á svæðinu sem þú hefur gengið, ókannaðar götur appelsínugular á kortinu, og listi yfir næstu ókönnuðu götur.

**Saga**
- Allar ferðir, með möguleika á að setja í uppáhald, sækja sem GPX eða eyða.
- **Innflutningur úr öðrum öppum** með GPX skrám (Strava, Garmin, Apple Health í gegnum t.d. HealthFit).
- Öryggisafrit sem texti.

### Takmarkanir
- Bein tenging við Strava og Apple Health er ekki möguleg í vefappi: Strava krefst netþjóns með leynilykli og Apple Health er bara aðgengilegt úr iPhone-öppum. GPX innflutningur er lausnin í bili.
- Raddleiðsögnin notar raddir símans. Ef síminn hefur ekki íslenska rödd les hann textann með annarri rödd. Á iPhone má bæta við íslenskri rödd í Stillingar → Aðgengi → Lesið efni → Raddir.
- Gögnin eru geymd á símanum sjálfum. Taktu öryggisafrit reglulega.

## Svona kemurðu því á símann
Staðsetning virkar aðeins yfir HTTPS, svo appið þarf að vera hýst:
1. Settu þessa möppu á GitHub og kveiktu á **GitHub Pages** (Settings → Pages → Deploy from branch), eða dragðu möppuna inn á netlify.com/drop.
2. Opnaðu slóðina í símanum.
3. **iPhone:** Deila → „Bæta á heimaskjá". **Android:** valmynd → „Setja upp app".

## Tækni
- Kort: Leaflet + OpenStreetMap
- Leiðaval og beygjuleiðbeiningar: OSRM fótgöngusnið (routing.openstreetmap.de)
- Götur, græn svæði, sjór og staðir: Overpass API (OpenStreetMap)
- Veður og hæð: Open-Meteo
- Heimilisföng: Nominatim
- Gögn: geymd á tækinu (localStorage). Götugögn hverfisins eru geymd í IndexedDB í 30 daga, svo appið virkar hratt og líka þegar kortagagnaþjónustan liggur niðri.

Opnu þjónusturnar eru ókeypis en ætlaðar til hóflegrar notkunar. Ef appið fer til margra notenda þarf að skipta yfir í t.d. GraphHopper, OpenRouteService eða Google Routes API (með lykli).
